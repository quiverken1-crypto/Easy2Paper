import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import { nanoid } from 'nanoid';
import { isPathInside, normalizeRelPath, sanitizeFilename } from './config.js';
import type { PaperDB } from './db.js';
import type { FileType, FolderNode, PaperRecord } from './types.js';
import { generateCiteKey, detectLanguage } from './bridges/citeBridge.js';

const SUPPORTED_EXTS = new Map<string, FileType>([
  ['.pdf', 'pdf'],
  ['.html', 'html'],
  ['.htm', 'html'],
  ['.md', 'md'],
  ['.markdown', 'md'],
  ['.txt', 'txt'],
  ['.png', 'image'],
  ['.jpg', 'image'],
  ['.jpeg', 'image'],
  ['.webp', 'image'],
  ['.svg', 'image'],
]);

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeReadOnly(filePath: string): void {
  try {
    fs.chmodSync(filePath, 0o444);
  } catch {
    // Windows NTFS may skip chmod in some setups
  }
}

function makeWritable(filePath: string): void {
  try {
    fs.chmodSync(filePath, 0o666);
  } catch {
    // ignore
  }
}

function uniqueFilePath(dir: string, filename: string): string {
  const ext = path.extname(filename);
  const base = sanitizeFilename(path.basename(filename, ext));
  let candidate = path.join(dir, `${base}${ext}`);
  let idx = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${idx})${ext}`);
    idx++;
  }
  return candidate;
}

export class LibraryStorage {
  public readonly db: PaperDB;
  private watcher: FSWatcher | null = null;
  private suppressedPaths = new Map<string, number>();

  constructor(db: PaperDB) {
    this.db = db;
  }

  private suppress(absPath: string, ttlMs = 2000): void {
    const key = path.resolve(absPath).toLowerCase();
    this.suppressedPaths.set(key, Date.now() + ttlMs);
  }

  public isSuppressed(absPath: string): boolean {
    const key = path.resolve(absPath).toLowerCase();
    const now = Date.now();
    for (const [supKey, until] of this.suppressedPaths.entries()) {
      if (now > until) {
        this.suppressedPaths.delete(supKey);
        continue;
      }
      if (key === supKey || key.startsWith(supKey + path.sep)) {
        return true;
      }
    }
    return false;
  }

  private resolveLibraryPath(rel: string): string {
    const clean = normalizeRelPath(rel);
    const full = path.resolve(this.db.paths.libraryDir, clean);
    if (!isPathInside(full, this.db.paths.libraryDir)) {
      throw new Error(`Invalid library path: ${rel}`);
    }
    return full;
  }

  // ---------- Disk <-> DB synchronization ----------

  public syncLibraryFromDisk(): { foldersAdded: number; papersAdded: number; papersRemoved: number } {
    const libDir = this.db.paths.libraryDir;
    fs.mkdirSync(libDir, { recursive: true });
    let foldersAdded = 0;
    let papersAdded = 0;
    let papersRemoved = 0;

    const existingFolders = new Set(this.db.listFolders().map((f) => f.rel_path));
    const diskFolders = new Set<string>();
    const diskFiles = new Set<string>();

    const walk = (dir: string) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const abs = path.join(dir, entry.name);
        const rel = normalizeRelPath(path.relative(libDir, abs));
        if (entry.isDirectory()) {
          diskFolders.add(rel);
          if (!existingFolders.has(rel)) {
            const parentRel = normalizeRelPath(path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel));
            this.db.upsertFolder(rel, entry.name, parentRel);
            foldersAdded++;
          }
          walk(abs);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (!SUPPORTED_EXTS.has(ext)) continue;
          diskFiles.add(rel);
          const existing = this.db.findPaperByIdentifier({ file_rel: rel });
          if (!existing) {
            const buf = fs.readFileSync(abs);
            const folderRel = normalizeRelPath(path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel));
            const title = path.basename(entry.name, ext).replace(/[_]+/g, ' ').trim();
            this.registerExistingLibraryFile(rel, folderRel, title, buf, ext);
            papersAdded++;
          }
        }
      }
    };

    walk(libDir);

    // Clean up folders deleted externally
    for (const f of existingFolders) {
      if (!diskFolders.has(f)) {
        this.db.db.prepare('DELETE FROM folders WHERE rel_path = ?').run(f);
      }
    }

    // Clean up papers whose backing file was deleted externally (keep paid_link/metadata-only records)
    for (const p of this.db.listPapers({ folder: '__ALL__' })) {
      if (p.file_rel && !diskFiles.has(normalizeRelPath(p.file_rel))) {
        this.db.deletePaperRow(p.id);
        papersRemoved++;
      }
    }

    return { foldersAdded, papersAdded, papersRemoved };
  }

  private registerExistingLibraryFile(
    fileRel: string,
    folderRel: string,
    title: string,
    buf: Buffer,
    ext: string
  ): PaperRecord {
    const id = 'p_' + nanoid(10);
    const hash = sha256(buf);
    const origFilename = `${id}_orig${ext}`;
    const origAbs = path.join(this.db.paths.originalsDir, origFilename);
    fs.writeFileSync(origAbs, buf);
    makeReadOnly(origAbs);

    const language = detectLanguage(title);
    const cite_key = generateCiteKey({ title, authors: [], year: null, journal: '', language }, (k) =>
      this.db.citeKeyExists(k)
    );
    const now = new Date().toISOString();
    const record: PaperRecord = {
      id,
      cite_key,
      title: title || 'Untitled',
      authors: [],
      year: null,
      journal: '',
      volume: '',
      issue: '',
      pages: '',
      doi: '',
      pmid: '',
      pmcid: '',
      arxiv_id: '',
      openalex_id: '',
      s2_id: '',
      url: '',
      pdf_url: '',
      abstract: '',
      language,
      access_tier: 'free_oa',
      folder_rel: folderRel,
      file_rel: fileRel,
      original_rel: origFilename,
      original_sha256: hash,
      file_type: SUPPORTED_EXTS.get(ext) || 'pdf',
      impact_factor: null,
      if_5yr: null,
      jcr_quartile: '',
      cas_division: '',
      cas_top: false,
      chinese_core: '',
      starred: false,
      is_read: false,
      tags: [],
      note: '',
      created_at: now,
      updated_at: now,
    };
    return this.db.insertPaper(record);
  }

  public startWatcher(onChange: (event: string, relPath: string) => void): void {
    if (this.watcher) return;
    let timer: NodeJS.Timeout | null = null;
    const scheduleSync = (event: string, absPath: string) => {
      if (this.isSuppressed(absPath)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          const result = this.syncLibraryFromDisk();
          if (result.foldersAdded > 0 || result.papersAdded > 0 || result.papersRemoved > 0) {
            onChange(event, normalizeRelPath(path.relative(this.db.paths.libraryDir, absPath)));
          }
        } catch {
          // ignore transient fs errors
        }
      }, 300);
    };

    this.watcher = chokidar.watch(this.db.paths.libraryDir, {
      ignoreInitial: true,
      depth: 10,
      awaitWriteFinish: { stabilityThreshold: 350, pollInterval: 100 },
    });
    this.watcher
      .on('add', (p) => scheduleSync('add', p))
      .on('unlink', (p) => scheduleSync('unlink', p))
      .on('addDir', (p) => scheduleSync('addDir', p))
      .on('unlinkDir', (p) => scheduleSync('unlinkDir', p));
  }

  public async stopWatcher(): Promise<void> {
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
  }

  // ---------- Folder operations ----------

  public createFolder(parentRel: string, rawName: string): FolderNode {
    const cleanParent = normalizeRelPath(parentRel);
    const name = sanitizeFilename(rawName, 64);
    if (!name) throw new Error('Folder name cannot be empty');
    const relPath = cleanParent ? `${cleanParent}/${name}` : name;
    const abs = this.resolveLibraryPath(relPath);
    this.suppress(abs);
    fs.mkdirSync(abs, { recursive: true });
    if (cleanParent) {
      const parentAbs = this.resolveLibraryPath(cleanParent);
      if (!fs.existsSync(parentAbs)) {
        fs.mkdirSync(parentAbs, { recursive: true });
      }
      const pName = path.posix.basename(cleanParent);
      const pParent = normalizeRelPath(path.posix.dirname(cleanParent) === '.' ? '' : path.posix.dirname(cleanParent));
      this.db.upsertFolder(cleanParent, pName, pParent);
    }
    return this.db.upsertFolder(relPath, name, cleanParent);
  }

  public ensureFolder(relPath: string): void {
    const clean = normalizeRelPath(relPath);
    if (!clean) return;
    const parts = clean.split('/');
    let cur = '';
    for (const part of parts) {
      const parent = cur;
      cur = cur ? `${cur}/${part}` : part;
      this.createFolder(parent, part);
    }
  }

  public renameFolder(oldRelRaw: string, newNameRaw: string): FolderNode {
    const oldRel = normalizeRelPath(oldRelRaw);
    if (!oldRel) throw new Error('Cannot rename root folder');
    const newName = sanitizeFilename(newNameRaw, 64);
    const parentRel = normalizeRelPath(path.posix.dirname(oldRel) === '.' ? '' : path.posix.dirname(oldRel));
    const newRel = parentRel ? `${parentRel}/${newName}` : newName;
    if (oldRel === newRel) {
      return this.db.getFolderByPath(oldRel) || this.db.upsertFolder(oldRel, newName, parentRel);
    }
    const oldAbs = this.resolveLibraryPath(oldRel);
    const newAbs = this.resolveLibraryPath(newRel);
    if (!fs.existsSync(oldAbs)) throw new Error(`Folder not found: ${oldRel}`);
    if (fs.existsSync(newAbs)) throw new Error(`Target folder already exists: ${newRel}`);
    this.suppress(oldAbs);
    this.suppress(newAbs);
    fs.renameSync(oldAbs, newAbs);
    this.rewriteFolderPrefixInDb(oldRel, newRel, newName, parentRel);
    return this.db.getFolderByPath(newRel)!;
  }

  public moveFolder(srcRelRaw: string, targetParentRaw: string): FolderNode {
    const srcRel = normalizeRelPath(srcRelRaw);
    const targetParent = normalizeRelPath(targetParentRaw);
    if (!srcRel) throw new Error('Cannot move root folder');
    if (targetParent === srcRel || targetParent.startsWith(`${srcRel}/`)) {
      throw new Error('Cannot move a folder into itself');
    }
    const name = path.posix.basename(srcRel);
    const newRel = targetParent ? `${targetParent}/${name}` : name;
    if (newRel === srcRel) {
      return this.db.getFolderByPath(srcRel)!;
    }
    if (targetParent) this.ensureFolder(targetParent);
    const srcAbs = this.resolveLibraryPath(srcRel);
    const dstAbs = this.resolveLibraryPath(newRel);
    if (!fs.existsSync(srcAbs)) throw new Error(`Folder not found: ${srcRel}`);
    if (fs.existsSync(dstAbs)) throw new Error(`Target already contains folder "${name}"`);
    this.suppress(srcAbs);
    this.suppress(dstAbs);
    fs.renameSync(srcAbs, dstAbs);
    this.rewriteFolderPrefixInDb(srcRel, newRel, name, targetParent);
    return this.db.getFolderByPath(newRel)!;
  }

  private rewriteFolderPrefixInDb(oldRel: string, newRel: string, newName: string, newParentRel: string): void {
    const now = new Date().toISOString();
    // Update target folder & descendants
    const allFolders = this.db.listFolders();
    for (const f of allFolders) {
      if (f.rel_path === oldRel) {
        this.db.db
          .prepare('UPDATE folders SET rel_path = ?, name = ?, parent_rel = ?, updated_at = ? WHERE id = ?')
          .run(newRel, newName, newParentRel, now, f.id);
      } else if (f.rel_path.startsWith(`${oldRel}/`)) {
        const suffix = f.rel_path.slice(oldRel.length);
        const updatedRel = newRel + suffix;
        const updatedParent = normalizeRelPath(path.posix.dirname(updatedRel) === '.' ? '' : path.posix.dirname(updatedRel));
        this.db.db
          .prepare('UPDATE folders SET rel_path = ?, parent_rel = ?, updated_at = ? WHERE id = ?')
          .run(updatedRel, updatedParent, now, f.id);
      }
    }
    // Update papers inside target folder & descendants
    const allPapers = this.db.listPapers({ folder: '__ALL__' });
    for (const p of allPapers) {
      if (p.folder_rel === oldRel || p.folder_rel.startsWith(`${oldRel}/`)) {
        const updatedFolder = newRel + p.folder_rel.slice(oldRel.length);
        const updatedFile = p.file_rel ? newRel + p.file_rel.slice(oldRel.length) : '';
        this.db.updatePaper(p.id, { folder_rel: updatedFolder, file_rel: updatedFile });
      }
    }
  }

  public reorderFolders(parentRelRaw: string, orderedRelPaths: string[]): FolderNode[] {
    const parentRel = normalizeRelPath(parentRelRaw);
    const now = new Date().toISOString();
    orderedRelPaths.forEach((rel, idx) => {
      const clean = normalizeRelPath(rel);
      this.db.db
        .prepare('UPDATE folders SET sort_order = ?, updated_at = ? WHERE rel_path = ? AND parent_rel = ?')
        .run(idx, now, clean, parentRel);
    });
    return this.db.listFolders();
  }

  public deleteFolder(relPathRaw: string): { deletedPapers: number } {
    const rel = normalizeRelPath(relPathRaw);
    if (!rel) throw new Error('Cannot delete root folder');
    const abs = this.resolveLibraryPath(rel);
    const affectedPapers = this.db
      .listPapers({ folder: '__ALL__' })
      .filter((p) => p.folder_rel === rel || p.folder_rel.startsWith(`${rel}/`));

    for (const p of affectedPapers) {
      this.cleanupPaperSidecars(p);
      this.db.deletePaperRow(p.id);
    }

    if (fs.existsSync(abs)) {
      this.suppress(abs);
      fs.rmSync(abs, { recursive: true, force: true });
    }
    this.db.db
      .prepare('DELETE FROM folders WHERE rel_path = ? OR rel_path LIKE ?')
      .run(rel, `${rel}/%`);
    return { deletedPapers: affectedPapers.length };
  }

  // ---------- Paper file operations (with immutable SHA-256 original backup) ----------

  public ingestBuffer(
    buf: Buffer,
    filename: string,
    folderRelRaw: string,
    meta: Partial<PaperRecord> = {}
  ): PaperRecord {
    const folderRel = normalizeRelPath(folderRelRaw);
    if (folderRel) this.ensureFolder(folderRel);

    const ext = path.extname(filename).toLowerCase() || '.pdf';
    const fileType = meta.file_type || SUPPORTED_EXTS.get(ext) || 'pdf';
    const id = meta.id || 'p_' + nanoid(10);
    const hash = sha256(buf);

    // 1. Save untouched read-only original backup copy
    const origFilename = `${id}_orig${ext}`;
    const origAbs = path.join(this.db.paths.originalsDir, origFilename);
    fs.writeFileSync(origAbs, buf);
    makeReadOnly(origAbs);

    // 2. Save working copy in true physical folder data/library/<folderRel>/
    const targetDir = this.resolveLibraryPath(folderRel);
    fs.mkdirSync(targetDir, { recursive: true });
    const targetAbs = uniqueFilePath(targetDir, filename);
    this.suppress(targetAbs);
    fs.writeFileSync(targetAbs, buf);
    const fileRel = normalizeRelPath(path.relative(this.db.paths.libraryDir, targetAbs));

    const title = (meta.title || path.basename(filename, ext)).trim() || 'Untitled';
    const language = meta.language || detectLanguage(title + ' ' + (meta.journal || ''));
    const cite_key =
      meta.cite_key && !this.db.citeKeyExists(meta.cite_key)
        ? meta.cite_key
        : generateCiteKey(
            { title, authors: meta.authors || [], year: meta.year ?? null, journal: meta.journal || '', language },
            (k) => this.db.citeKeyExists(k)
          );

    const now = new Date().toISOString();
    const record: PaperRecord = {
      id,
      cite_key,
      title,
      authors: meta.authors || [],
      year: meta.year ?? null,
      journal: meta.journal || '',
      volume: meta.volume || '',
      issue: meta.issue || '',
      pages: meta.pages || '',
      doi: meta.doi || '',
      pmid: meta.pmid || '',
      pmcid: meta.pmcid || '',
      arxiv_id: meta.arxiv_id || '',
      openalex_id: meta.openalex_id || '',
      s2_id: meta.s2_id || '',
      url: meta.url || '',
      pdf_url: meta.pdf_url || '',
      abstract: meta.abstract || '',
      language,
      access_tier: meta.access_tier || 'free_oa',
      folder_rel: folderRel,
      file_rel: fileRel,
      original_rel: origFilename,
      original_sha256: hash,
      file_type: fileType,
      impact_factor: meta.impact_factor ?? null,
      if_5yr: meta.if_5yr ?? null,
      jcr_quartile: meta.jcr_quartile || '',
      cas_division: meta.cas_division || '',
      cas_top: Boolean(meta.cas_top),
      chinese_core: meta.chinese_core || '',
      starred: Boolean(meta.starred),
      is_read: Boolean(meta.is_read),
      tags: meta.tags || [],
      note: meta.note || '',
      created_at: now,
      updated_at: now,
    };

    return this.db.insertPaper(record);
  }

  public createMetadataOnlyPaper(folderRelRaw: string, meta: Partial<PaperRecord>): PaperRecord {
    const folderRel = normalizeRelPath(folderRelRaw);
    if (folderRel) this.ensureFolder(folderRel);
    const id = meta.id || 'p_' + nanoid(10);
    const title = (meta.title || 'Untitled').trim();
    const language = meta.language || detectLanguage(title + ' ' + (meta.journal || ''));
    const cite_key =
      meta.cite_key && !this.db.citeKeyExists(meta.cite_key)
        ? meta.cite_key
        : generateCiteKey(
            { title, authors: meta.authors || [], year: meta.year ?? null, journal: meta.journal || '', language },
            (k) => this.db.citeKeyExists(k)
          );
    const now = new Date().toISOString();
    const record: PaperRecord = {
      id,
      cite_key,
      title,
      authors: meta.authors || [],
      year: meta.year ?? null,
      journal: meta.journal || '',
      volume: meta.volume || '',
      issue: meta.issue || '',
      pages: meta.pages || '',
      doi: meta.doi || '',
      pmid: meta.pmid || '',
      pmcid: meta.pmcid || '',
      arxiv_id: meta.arxiv_id || '',
      openalex_id: meta.openalex_id || '',
      s2_id: meta.s2_id || '',
      url: meta.url || '',
      pdf_url: meta.pdf_url || '',
      abstract: meta.abstract || '',
      language,
      access_tier: meta.access_tier || 'paid_link',
      folder_rel: folderRel,
      file_rel: '',
      original_rel: '',
      original_sha256: '',
      file_type: 'link',
      impact_factor: meta.impact_factor ?? null,
      if_5yr: meta.if_5yr ?? null,
      jcr_quartile: meta.jcr_quartile || '',
      cas_division: meta.cas_division || '',
      cas_top: Boolean(meta.cas_top),
      chinese_core: meta.chinese_core || '',
      starred: Boolean(meta.starred),
      is_read: Boolean(meta.is_read),
      tags: meta.tags || [],
      note: meta.note || '',
      created_at: now,
      updated_at: now,
    };
    return this.db.insertPaper(record);
  }

  public renamePaper(paperId: string, newName: string, renameFileOnDisk = true): PaperRecord {
    const paper = this.db.getPaper(paperId);
    if (!paper) throw new Error(`Paper not found: ${paperId}`);
    const cleanTitle = newName.trim();
    if (!cleanTitle) throw new Error('Title cannot be empty');

    let nextFileRel = paper.file_rel;
    if (renameFileOnDisk && paper.file_rel) {
      const oldAbs = this.resolveLibraryPath(paper.file_rel);
      if (fs.existsSync(oldAbs)) {
        const ext = path.extname(oldAbs);
        const dir = path.dirname(oldAbs);
        const desiredBase = sanitizeFilename(cleanTitle.endsWith(ext) ? path.basename(cleanTitle, ext) : cleanTitle);
        const sameName = path.basename(oldAbs, ext) === desiredBase;
        if (!sameName) {
          const newAbs = uniqueFilePath(dir, `${desiredBase}${ext}`);
          this.suppress(oldAbs);
          this.suppress(newAbs);
          fs.renameSync(oldAbs, newAbs);
          nextFileRel = normalizeRelPath(path.relative(this.db.paths.libraryDir, newAbs));
        }
      }
    }
    // IMPORTANT: original_rel / original_sha256 in data/originals/ is NEVER touched!
    return this.db.updatePaper(paper.id, { title: cleanTitle, file_rel: nextFileRel })!;
  }

  public movePapers(paperIds: string[], targetFolderRaw: string): PaperRecord[] {
    const targetFolder = normalizeRelPath(targetFolderRaw);
    if (targetFolder) this.ensureFolder(targetFolder);
    const dstDir = this.resolveLibraryPath(targetFolder);
    fs.mkdirSync(dstDir, { recursive: true });

    const moved: PaperRecord[] = [];
    for (const id of paperIds) {
      const paper = this.db.getPaper(id);
      if (!paper) continue;
      if (paper.folder_rel === targetFolder) {
        moved.push(paper);
        continue;
      }
      let nextFileRel = paper.file_rel;
      if (paper.file_rel) {
        const srcAbs = this.resolveLibraryPath(paper.file_rel);
        if (fs.existsSync(srcAbs)) {
          const dstAbs = uniqueFilePath(dstDir, path.basename(srcAbs));
          this.suppress(srcAbs);
          this.suppress(dstAbs);
          fs.renameSync(srcAbs, dstAbs);
          nextFileRel = normalizeRelPath(path.relative(this.db.paths.libraryDir, dstAbs));
        }
      }
      const updated = this.db.updatePaper(paper.id, { folder_rel: targetFolder, file_rel: nextFileRel });
      if (updated) moved.push(updated);
    }
    return moved;
  }

  public copyPapers(paperIds: string[], targetFolderRaw: string): PaperRecord[] {
    const targetFolder = normalizeRelPath(targetFolderRaw);
    if (targetFolder) this.ensureFolder(targetFolder);
    const copies: PaperRecord[] = [];
    for (const id of paperIds) {
      const paper = this.db.getPaper(id);
      if (!paper) continue;
      if (paper.file_rel) {
        const srcAbs = this.resolveLibraryPath(paper.file_rel);
        if (fs.existsSync(srcAbs)) {
          const buf = fs.readFileSync(srcAbs);
          const copy = this.ingestBuffer(buf, path.basename(srcAbs), targetFolder, {
            title: paper.title,
            authors: paper.authors,
            year: paper.year,
            journal: paper.journal,
            volume: paper.volume,
            issue: paper.issue,
            pages: paper.pages,
            doi: paper.doi,
            pmid: paper.pmid,
            pmcid: paper.pmcid,
            arxiv_id: paper.arxiv_id,
            openalex_id: paper.openalex_id,
            s2_id: paper.s2_id,
            url: paper.url,
            pdf_url: paper.pdf_url,
            abstract: paper.abstract,
            language: paper.language,
            access_tier: paper.access_tier,
            file_type: paper.file_type,
            impact_factor: paper.impact_factor,
            if_5yr: paper.if_5yr,
            jcr_quartile: paper.jcr_quartile,
            cas_division: paper.cas_division,
            cas_top: paper.cas_top,
            chinese_core: paper.chinese_core,
            starred: paper.starred,
            is_read: paper.is_read,
            tags: paper.tags,
            note: paper.note,
          });
          copies.push(copy);
          continue;
        }
      }
      copies.push(
        this.createMetadataOnlyPaper(targetFolder, {
          ...paper,
          id: undefined,
          cite_key: undefined,
        })
      );
    }
    return copies;
  }

  private cleanupPaperSidecars(paper: PaperRecord): void {
    if (paper.original_rel) {
      const origAbs = path.join(this.db.paths.originalsDir, paper.original_rel);
      if (fs.existsSync(origAbs)) {
        makeWritable(origAbs);
        fs.rmSync(origAbs, { force: true });
      }
    }
    const annJson = path.join(this.db.paths.annotationsDir, `${paper.id}.json`);
    if (fs.existsSync(annJson)) fs.rmSync(annJson, { force: true });
    const snips = this.db.listSnippets(paper.id);
    for (const s of snips) {
      if (s.image_rel) {
        const sp = path.join(this.db.paths.snippetsDir, s.image_rel);
        if (fs.existsSync(sp)) fs.rmSync(sp, { force: true });
      }
    }
  }

  public deletePapers(paperIds: string[]): number {
    let count = 0;
    for (const id of paperIds) {
      const paper = this.db.getPaper(id);
      if (!paper) continue;
      if (paper.file_rel) {
        const abs = this.resolveLibraryPath(paper.file_rel);
        if (fs.existsSync(abs)) {
          this.suppress(abs);
          fs.rmSync(abs, { force: true });
        }
      }
      this.cleanupPaperSidecars(paper);
      this.db.deletePaperRow(paper.id);
      count++;
    }
    return count;
  }

  public getPaperAbsoluteFile(paper: PaperRecord): string | null {
    if (!paper.file_rel) return null;
    const abs = this.resolveLibraryPath(paper.file_rel);
    return fs.existsSync(abs) ? abs : null;
  }

  public getPaperOriginalFile(paper: PaperRecord): string | null {
    if (!paper.original_rel) return null;
    const abs = path.join(this.db.paths.originalsDir, paper.original_rel);
    return fs.existsSync(abs) ? abs : null;
  }

  public attachFileToExistingPaper(
    paperId: string,
    buf: Buffer,
    filename: string,
    options: { fileType?: FileType; accessTier?: PaperRecord['access_tier']; pdfUrl?: string; metaPatch?: Partial<PaperRecord> } = {}
  ): PaperRecord {
    const paper = this.db.getPaper(paperId);
    if (!paper) throw new Error(`Paper not found: ${paperId}`);
    const folderRel = normalizeRelPath(paper.folder_rel);
    if (folderRel) this.ensureFolder(folderRel);

    const ext = path.extname(filename).toLowerCase() || '.pdf';
    const fileType = options.fileType || SUPPORTED_EXTS.get(ext) || 'pdf';
    const hash = sha256(buf);

    // Replace previous original backup cleanly only if user explicitly attaches/replaces file
    if (paper.original_rel) {
      const oldOrig = path.join(this.db.paths.originalsDir, paper.original_rel);
      if (fs.existsSync(oldOrig)) {
        makeWritable(oldOrig);
        fs.rmSync(oldOrig, { force: true });
      }
    }
    const origFilename = `${paper.id}_orig${ext}`;
    const origAbs = path.join(this.db.paths.originalsDir, origFilename);
    fs.writeFileSync(origAbs, buf);
    makeReadOnly(origAbs);

    // Remove previous working copy if replacing
    if (paper.file_rel) {
      const oldLib = this.resolveLibraryPath(paper.file_rel);
      if (fs.existsSync(oldLib)) {
        this.suppress(oldLib);
        fs.rmSync(oldLib, { force: true });
      }
    }

    const targetDir = this.resolveLibraryPath(folderRel);
    fs.mkdirSync(targetDir, { recursive: true });
    const targetAbs = uniqueFilePath(targetDir, filename);
    this.suppress(targetAbs);
    fs.writeFileSync(targetAbs, buf);
    const fileRel = normalizeRelPath(path.relative(this.db.paths.libraryDir, targetAbs));

    return this.db.updatePaper(paper.id, {
      ...(options.metaPatch || {}),
      file_rel: fileRel,
      original_rel: origFilename,
      original_sha256: hash,
      file_type: fileType,
      access_tier: options.accessTier || (fileType === 'html' ? 'free_web' : 'free_oa'),
      ...(options.pdfUrl ? { pdf_url: options.pdfUrl } : {}),
    })!;
  }

  public verifyOriginalIntegrity(paperId: string): { valid: boolean; expected: string; actual: string } {
    const paper = this.db.getPaper(paperId);
    if (!paper || !paper.original_rel) {
      return { valid: false, expected: '', actual: '' };
    }
    const abs = this.getPaperOriginalFile(paper);
    if (!abs) return { valid: false, expected: paper.original_sha256, actual: '' };
    const actual = sha256(fs.readFileSync(abs));
    return { valid: actual === paper.original_sha256, expected: paper.original_sha256, actual };
  }
}
