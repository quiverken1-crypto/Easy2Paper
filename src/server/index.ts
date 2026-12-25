import cors from 'cors';
import chokidar from 'chokidar';
import express, { type Request, type Response } from 'express';
import multer from 'multer';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import {
  ensureDataDirs,
  getPaths,
  loadConfig,
  migrateDataDir,
  saveConfig,
} from '../core/config.js';
import { PaperDB } from '../core/db.js';
import { LibraryStorage } from '../core/storage.js';
import {
  exportAllCitations,
  formatCitation,
  syncBibToPaths,
  type CitationStyle,
} from '../core/bridges/citeBridge.js';
import { fetchPaperByInput } from '../core/bridges/fetchBridge.js';
import { fetchCitationGraph } from '../core/bridges/graphBridge.js';
import { exportAnnotatedPdfCopy } from '../core/bridges/pdfExportBridge.js';
import { importRankTableFromFile, lookupJournalRank } from '../core/bridges/rankBridge.js';
import { searchPapers } from '../core/bridges/searchBridge.js';
import {
  ocrImageBase64Windows,
  runPdf2zhBridge,
  translateText,
} from '../core/bridges/translateBridge.js';
import type { AnnotationKind, AppConfig } from '../core/types.js';

export interface ServerContext {
  db: PaperDB;
  storage: LibraryStorage;
  getConfig: () => AppConfig;
  reloadConfig: () => AppConfig;
}

function getParamStr(val: unknown): string {
  if (typeof val === 'string') return val;
  if (Array.isArray(val) && typeof val[0] === 'string') return val[0];
  return '';
}

function revealInExplorer(targetPath: string): void {
  if (process.platform === 'win32') {
    if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
      execFile('explorer.exe', [targetPath]);
    } else {
      execFile('explorer.exe', ['/select,', targetPath]);
    }
  }
}

export function createServerApp(appRootOverride?: string) {
  let paths = getPaths(appRootOverride);
  ensureDataDirs(paths);
  let config = loadConfig(paths);
  let db = new PaperDB(paths);
  let storage = new LibraryStorage(db);

  // Sync physical library directory on boot
  storage.syncLibraryFromDisk();

  const sseClients = new Set<Response>();
  const broadcast = (event: string, data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  storage.startWatcher((event, relPath) => {
    broadcast('library_changed', { event, relPath, ts: Date.now() });
  });

  // Watch data/inbox/ for auto-captured PDFs from the in-app WebView2 browser window or user drops
  let inboxWatcher = chokidar.watch(paths.inboxDir, {
    ignoreInitial: true,
    depth: 1,
    awaitWriteFinish: { stabilityThreshold: 450, pollInterval: 100 },
  });
  const handleInboxFile = (absFile: string) => {
    try {
      if (!fs.existsSync(absFile)) return;
      const baseName = path.basename(absFile);
      if (baseName.startsWith('.') || /\.(crdownload|part|tmp)$/i.test(baseName)) return;
      const ext = path.extname(baseName).toLowerCase();
      if (!/\.(pdf|html|htm|md|txt)$/i.test(ext)) return;

      const buf = fs.readFileSync(absFile);
      if (ext === '.pdf' && (buf.length < 100 || buf.subarray(0, 5).toString('ascii') !== '%PDF-')) {
        return;
      }

      const m = baseName.match(/^(p_[A-Za-z0-9_-]+)__(.+)$/);
      if (m) {
        const paperId = m[1];
        const cleanName = m[2];
        const existingPaper = db.getPaper(paperId);
        if (existingPaper) {
          storage.attachFileToExistingPaper(existingPaper.id, buf, cleanName, {
            fileType: ext === '.pdf' ? 'pdf' : ext === '.html' || ext === '.htm' ? 'html' : 'txt',
            accessTier: ext === '.pdf' ? 'free_oa' : 'free_web',
          });
          fs.rmSync(absFile, { force: true });
          maybeAutoSyncBib();
          broadcast('library_changed', { event: 'captured', paperId: existingPaper.id, ts: Date.now() });
          return;
        }
      }

      const ingested = storage.ingestBuffer(buf, baseName, '', {
        access_tier: ext === '.pdf' ? 'free_oa' : 'free_web',
      });
      fs.rmSync(absFile, { force: true });
      maybeAutoSyncBib();
      broadcast('library_changed', { event: 'captured', paperId: ingested.id, ts: Date.now() });
    } catch {
      // ignore transient fs errors while browser finalizes download
    }
  };
  inboxWatcher.on('add', handleInboxFile);

  const maybeAutoSyncBib = () => {
    if (config.autoSyncBib && config.bibSyncTarget) {
      try {
        const all = db.listPapers({ folder: '__ALL__' });
        syncBibToPaths(all, path.join(paths.exportsDir, 'ref.bib'), config.bibSyncTarget);
      } catch {
        // never fail user mutations if external thesis path is temporarily unavailable
      }
    }
  };

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '25mb' }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 120 * 1024 * 1024 },
  });

  // ---- Health & Events ----
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      version: '0.1.0',
      dataDir: paths.dataDir,
      libraryDir: paths.libraryDir,
      inboxDir: paths.inboxDir,
      paperCount: db.countPapers(),
    });
  });

  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: ready\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    sseClients.add(res);
    req.on('close', () => {
      sseClients.delete(res);
    });
  });

  // ---- Folders ----
  app.get('/api/folders', (_req, res) => {
    const folders = db.listFolders();
    const rootCount = db.listPapers({ folder: '' }).length;
    const totalCount = db.countPapers();
    res.json({ folders, rootCount, totalCount, libraryDir: paths.libraryDir });
  });

  app.post('/api/folders', (req, res) => {
    try {
      const parentRel = String(req.body?.parentRel || '');
      const name = String(req.body?.name || '').trim();
      const folder = storage.createFolder(parentRel, name);
      broadcast('library_changed', { event: 'folder_create', relPath: folder.rel_path });
      res.status(201).json({ folder });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/folders/rename', (req, res) => {
    try {
      const folder = storage.renameFolder(String(req.body?.relPath || ''), String(req.body?.newName || ''));
      broadcast('library_changed', { event: 'folder_rename', relPath: folder.rel_path });
      res.json({ folder });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/folders/move', (req, res) => {
    try {
      const folder = storage.moveFolder(String(req.body?.srcRel || ''), String(req.body?.targetParentRel || ''));
      broadcast('library_changed', { event: 'folder_move', relPath: folder.rel_path });
      res.json({ folder });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/folders/reorder', (req, res) => {
    try {
      const folders = storage.reorderFolders(
        String(req.body?.parentRel || ''),
        Array.isArray(req.body?.orderedRelPaths) ? req.body.orderedRelPaths.map(String) : []
      );
      res.json({ folders });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/folders/reveal', (req, res) => {
    const rel = String(req.body?.relPath || '').replace(/\\/g, '/').replace(/\.\./g, '');
    const target = path.resolve(paths.libraryDir, rel);
    if (!fs.existsSync(target)) {
      res.status(404).json({ error: 'Folder not found' });
      return;
    }
    revealInExplorer(target);
    res.json({ ok: true, path: target });
  });

  app.delete('/api/folders', (req, res) => {
    try {
      const rel = String(req.body?.relPath || getParamStr(req.query.relPath));
      const result = storage.deleteFolder(rel);
      maybeAutoSyncBib();
      broadcast('library_changed', { event: 'folder_delete', relPath: rel });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Papers ----
  app.get('/api/papers', (req, res) => {
    const folder = req.query.folder !== undefined ? getParamStr(req.query.folder) : '__ALL__';
    const includeSubfolders = getParamStr(req.query.includeSubfolders) === 'true';
    const q = getParamStr(req.query.q);
    const starred = getParamStr(req.query.starred) === 'true' ? true : undefined;
    const isReadRaw = getParamStr(req.query.isRead);
    const isRead = isReadRaw === 'true' ? true : isReadRaw === 'false' ? false : undefined;
    const minIfRaw = getParamStr(req.query.minIf);
    const minIf = minIfRaw ? Number.parseFloat(minIfRaw) : undefined;
    const quartile = getParamStr(req.query.quartile) || undefined;
    const casDivision = getParamStr(req.query.casDivision) || undefined;
    const sort = (getParamStr(req.query.sort) || 'created_desc') as
      | 'created_desc'
      | 'year_desc'
      | 'if_desc'
      | 'title_asc'
      | 'updated_desc';

    const papers = db.listPapers({
      folder,
      includeSubfolders,
      q,
      starred,
      isRead,
      minIf,
      quartile,
      casDivision,
      sort,
    });
    res.json({ papers, total: papers.length });
  });

  app.get('/api/papers/:id', (req, res) => {
    const paper = db.getPaper(req.params.id);
    if (!paper) {
      res.status(404).json({ error: 'Paper not found' });
      return;
    }
    const integrity = paper.original_rel ? storage.verifyOriginalIntegrity(paper.id) : null;
    res.json({ paper, integrity });
  });

  app.post('/api/papers/import', upload.array('files', 30), async (req, res) => {
    try {
      const files = (req.files as Express.Multer.File[]) || [];
      const folder = String(req.body?.folder || '');
      const imported = [];
      for (const f of files) {
        // Fix latin1 -> utf8 filename decoding in multer on Windows/Chrome
        const decodedName = Buffer.from(f.originalname, 'latin1').toString('utf8');
        const safeName = /[\ufffd]/.test(decodedName) ? f.originalname : decodedName;
        const paper = storage.ingestBuffer(f.buffer, safeName, folder, {
          title: path.basename(safeName, path.extname(safeName)).replace(/[_]+/g, ' ').trim(),
        });
        imported.push(paper);
      }
      maybeAutoSyncBib();
      broadcast('library_changed', { event: 'import', count: imported.length });
      res.status(201).json({ papers: imported });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/papers/:id', async (req, res) => {
    try {
      const existing = db.getPaper(req.params.id);
      if (!existing) {
        res.status(404).json({ error: 'Paper not found' });
        return;
      }
      let next = existing;
      if (typeof req.body?.title === 'string' && req.body.title.trim() && req.body.title.trim() !== existing.title) {
        next = storage.renamePaper(existing.id, req.body.title.trim(), req.body?.renameFileOnDisk !== false);
      }
      const patch: Record<string, unknown> = {};
      for (const k of [
        'authors', 'year', 'journal', 'volume', 'issue', 'pages', 'doi', 'pmid', 'pmcid',
        'url', 'abstract', 'language', 'impact_factor', 'if_5yr', 'jcr_quartile',
        'cas_division', 'cas_top', 'chinese_core', 'starred', 'is_read', 'tags', 'note',
      ]) {
        if (req.body?.[k] !== undefined) patch[k] = req.body[k];
      }
      if (Object.keys(patch).length > 0) {
        next = db.updatePaper(existing.id, patch)!;
      }
      if (typeof patch.journal === 'string' && patch.journal && patch.impact_factor === undefined) {
        const rk = await lookupJournalRank(db, config, patch.journal);
        if (rk) {
          next = db.updatePaper(existing.id, {
            impact_factor: rk.impact_factor,
            if_5yr: rk.if_5yr,
            jcr_quartile: rk.jcr_quartile,
            cas_division: rk.cas_division,
            cas_top: rk.cas_top,
            chinese_core: rk.chinese_core,
          })!;
        }
      }
      maybeAutoSyncBib();
      broadcast('library_changed', { event: 'update', paperId: next.id });
      res.json({ paper: next });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/papers/move', (req, res) => {
    try {
      const ids = Array.isArray(req.body?.paperIds) ? req.body.paperIds.map(String) : [];
      const targetFolder = String(req.body?.targetFolder ?? '');
      const papers = storage.movePapers(ids, targetFolder);
      broadcast('library_changed', { event: 'move', count: papers.length });
      res.json({ papers });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/papers/copy', (req, res) => {
    try {
      const ids = Array.isArray(req.body?.paperIds) ? req.body.paperIds.map(String) : [];
      const targetFolder = String(req.body?.targetFolder ?? '');
      const papers = storage.copyPapers(ids, targetFolder);
      maybeAutoSyncBib();
      broadcast('library_changed', { event: 'copy', count: papers.length });
      res.json({ papers });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/papers', (req, res) => {
    try {
      const ids = Array.isArray(req.body?.paperIds)
        ? req.body.paperIds.map(String)
        : req.query.id
        ? [getParamStr(req.query.id)]
        : [];
      const deleted = storage.deletePapers(ids);
      maybeAutoSyncBib();
      broadcast('library_changed', { event: 'delete', count: deleted });
      res.json({ ok: true, deleted });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/papers/:id/file', (req, res) => {
    const paper = db.getPaper(req.params.id);
    if (!paper) {
      res.status(404).json({ error: 'Paper not found' });
      return;
    }
    const abs = storage.getPaperAbsoluteFile(paper);
    if (!abs) {
      res.status(404).json({ error: 'No local file attached to this paper' });
      return;
    }
    res.sendFile(abs);
  });

  app.get('/api/papers/:id/original', (req, res) => {
    const paper = db.getPaper(req.params.id);
    if (!paper) {
      res.status(404).json({ error: 'Paper not found' });
      return;
    }
    const abs = storage.getPaperOriginalFile(paper);
    if (!abs) {
      res.status(404).json({ error: 'No original backup file found' });
      return;
    }
    res.sendFile(abs);
  });

  // ---- Browser Connector Ingest (Zotero-style Chrome/Edge Extension) ----
  app.post('/api/papers/browser-ingest', upload.single('file'), async (req, res) => {
    try {
      const f = req.file as Express.Multer.File | undefined;
      const paperId = String(req.body?.paperId || '').trim();
      const doi = String(req.body?.doi || '').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').trim().toLowerCase();
      const title = String(req.body?.title || '').trim();
      const url = String(req.body?.url || '').trim();
      const folder = String(req.body?.folder || '').trim();

      let pdfBuf: Buffer | null = null;
      let filename = 'captured.pdf';
      if (f) {
        const decodedName = Buffer.from(f.originalname, 'latin1').toString('utf8');
        filename = /[\ufffd]/.test(decodedName) ? f.originalname : decodedName;
        pdfBuf = f.buffer;
      } else if (typeof req.body?.pdfBase64 === 'string' && req.body.pdfBase64.length > 200) {
        const clean = req.body.pdfBase64.replace(/^data:application\/pdf;base64,/, '');
        pdfBuf = Buffer.from(clean, 'base64');
        filename = `${(title || 'captured').replace(/[<>:"/\\|?*]/g, ' ').slice(0, 70).trim() || 'captured'}.pdf`;
      }

      if (pdfBuf && (pdfBuf.length < 100 || pdfBuf.subarray(0, 5).toString('ascii') !== '%PDF-')) {
        res.status(400).json({ error: 'Uploaded content is not a valid PDF file' });
        return;
      }

      // Check existing by paperId or DOI
      const existing =
        (paperId ? db.getPaper(paperId) : null) ||
        (doi ? db.findPaperByIdentifier({ doi }) : null);

      if (pdfBuf && existing) {
        const upgraded = storage.attachFileToExistingPaper(existing.id, pdfBuf, filename, {
          fileType: 'pdf',
          accessTier: 'free_oa',
          metaPatch: {
            ...(title && !existing.title ? { title } : {}),
            ...(url && !existing.url ? { url } : {}),
            ...(doi && !existing.doi ? { doi } : {}),
          },
        });
        maybeAutoSyncBib();
        broadcast('library_changed', { event: 'captured', paperId: upgraded.id, ts: Date.now() });
        res.json({ ok: true, upgraded: true, paper: upgraded });
        return;
      }

      if (pdfBuf) {
        // Enrich metadata via DOI/URL if available, else ingest directly with provided title
        let metaPaper = null;
        if (doi || url) {
          const outcome = await fetchPaperByInput(db, storage, config, doi || url, {
            folder,
            hints: { title, doi, url, pdf_url: '' },
          });
          metaPaper = storage.attachFileToExistingPaper(outcome.paper.id, pdfBuf, filename, {
            fileType: 'pdf',
            accessTier: 'free_oa',
          });
        } else {
          metaPaper = storage.ingestBuffer(pdfBuf, filename, folder, {
            title: title || path.basename(filename, path.extname(filename)),
            url,
            doi,
            access_tier: 'free_oa',
            file_type: 'pdf',
          });
        }
        maybeAutoSyncBib();
        broadcast('library_changed', { event: 'captured', paperId: metaPaper.id, ts: Date.now() });
        res.status(201).json({ ok: true, upgraded: false, paper: metaPaper });
        return;
      }

      // Fallback: no PDF bytes sent -> run normal OA fetch waterfall
      if (!doi && !url) {
        res.status(400).json({ error: 'Provide either a PDF file/pdfBase64, doi, or url' });
        return;
      }
      const outcome = await fetchPaperByInput(db, storage, config, doi || url, {
        folder,
        hints: { title, doi, url },
      });
      maybeAutoSyncBib();
      broadcast('library_changed', { event: 'fetch', paperId: outcome.paper.id, ts: Date.now() });
      res.json({ ok: true, upgraded: false, ...outcome });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/papers/:id/attach', upload.single('file'), (req, res) => {
    try {
      const f = req.file as Express.Multer.File | undefined;
      if (!f) {
        res.status(400).json({ error: 'File is required' });
        return;
      }
      const decodedName = Buffer.from(f.originalname, 'latin1').toString('utf8');
      const safeName = /[\ufffd]/.test(decodedName) ? f.originalname : decodedName;
      const paper = storage.attachFileToExistingPaper(String(req.params.id), f.buffer, safeName);
      broadcast('library_changed', { event: 'attach', paperId: paper.id });
      res.json({ paper });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/open-external', (req, res) => {
    const url = String(req.body?.url || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      res.status(400).json({ error: 'Only http/https URLs are allowed' });
      return;
    }
    if (process.platform === 'win32') {
      execFile('cmd.exe', ['/c', 'start', '', url], { windowsHide: true });
    } else if (process.platform === 'darwin') {
      execFile('open', [url]);
    } else {
      execFile('xdg-open', [url]);
    }
    res.json({ ok: true, url });
  });

  app.post('/api/papers/:id/reveal', (req, res) => {
    const paper = db.getPaper(req.params.id);
    if (!paper) {
      res.status(404).json({ error: 'Paper not found' });
      return;
    }
    const abs = storage.getPaperAbsoluteFile(paper) || paths.libraryDir;
    revealInExplorer(abs);
    res.json({ ok: true, path: abs });
  });

  // ---- Annotations & Snippets ----
  app.get('/api/papers/:id/annotations', (req, res) => {
    const items = db.listAnnotations(req.params.id);
    res.json({ items });
  });

  app.post('/api/papers/:id/annotations', (req, res) => {
    try {
      const paper = db.getPaper(req.params.id);
      if (!paper) {
        res.status(404).json({ error: 'Paper not found' });
        return;
      }
      const item = db.addAnnotation({
        paper_id: paper.id,
        page: Number(req.body?.page || 1),
        kind: (req.body?.kind || 'highlight') as AnnotationKind,
        color: String(req.body?.color || '#fde047'),
        payload: (req.body?.payload || {}) as Record<string, unknown>,
      });
      res.status(201).json({ item });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/papers/:id/annotations/:annId', (req, res) => {
    const ok = db.deleteAnnotation(req.params.id, req.params.annId);
    res.json({ ok });
  });

  app.post('/api/papers/:id/export-annotated', async (req, res) => {
    try {
      const paper = db.getPaper(req.params.id);
      if (!paper) {
        res.status(404).json({ error: 'Paper not found' });
        return;
      }
      const orig = storage.getPaperOriginalFile(paper) || storage.getPaperAbsoluteFile(paper);
      if (!orig || !orig.toLowerCase().endsWith('.pdf')) {
        res.status(400).json({ error: 'Only PDF papers support annotated PDF export' });
        return;
      }
      const anns = db.listAnnotations(paper.id);
      const outPath = await exportAnnotatedPdfCopy(paper, orig, anns, paths.exportsDir);
      res.json({ ok: true, path: outPath, filename: path.basename(outPath) });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/exports/reveal', (req, res) => {
    const safe = path.basename(String(req.body?.filename || ''));
    const full = path.join(paths.exportsDir, safe);
    if (!safe || !fs.existsSync(full)) {
      revealInExplorer(paths.exportsDir);
      res.json({ ok: true, path: paths.exportsDir });
      return;
    }
    revealInExplorer(full);
    res.json({ ok: true, path: full });
  });

  app.get('/api/exports/:filename', (req, res) => {
    const safe = path.basename(req.params.filename);
    const full = path.join(paths.exportsDir, safe);
    if (!fs.existsSync(full)) {
      res.status(404).json({ error: 'Export not found' });
      return;
    }
    res.download(full);
  });

  app.get('/api/papers/:id/snippets', (req, res) => {
    res.json({ items: db.listSnippets(req.params.id) });
  });

  app.post('/api/papers/:id/snippets', (req, res) => {
    try {
      const paper = db.getPaper(req.params.id);
      if (!paper) {
        res.status(404).json({ error: 'Paper not found' });
        return;
      }
      let imageRel = '';
      if (typeof req.body?.imageBase64 === 'string' && req.body.imageBase64.length > 20) {
        const clean = req.body.imageBase64.replace(/^data:image\/\w+;base64,/, '');
        imageRel = `${paper.id}_${nanoid(8)}.png`;
        fs.writeFileSync(path.join(paths.snippetsDir, imageRel), Buffer.from(clean, 'base64'));
      }
      const item = db.addSnippet({
        paper_id: paper.id,
        page: req.body?.page != null ? Number(req.body.page) : null,
        kind: imageRel ? 'image' : 'text',
        text_content: String(req.body?.textContent || ''),
        image_rel: imageRel,
        note: String(req.body?.note || ''),
      });
      res.status(201).json({ item });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/papers/:id/snippets/:snipId', (req, res) => {
    const deleted = db.deleteSnippet(req.params.id, req.params.snipId);
    if (deleted?.image_rel) {
      const sp = path.join(paths.snippetsDir, deleted.image_rel);
      if (fs.existsSync(sp)) fs.rmSync(sp, { force: true });
    }
    res.json({ ok: Boolean(deleted) });
  });

  app.get('/api/snippets/file/:filename', (req, res) => {
    const safe = path.basename(req.params.filename);
    const full = path.join(paths.snippetsDir, safe);
    if (!fs.existsSync(full)) {
      res.status(404).json({ error: 'Snippet image not found' });
      return;
    }
    res.sendFile(full);
  });

  // ---- Search & Fetch ----
  app.get('/api/search', async (req, res) => {
    try {
      const q = getParamStr(req.query.q).trim();
      if (!q) {
        res.status(400).json({ error: 'Query q is required' });
        return;
      }
      const sourcesRaw = getParamStr(req.query.sources);
      const sources = sourcesRaw ? sourcesRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
      const oaOnly = getParamStr(req.query.oaOnly) === 'true';
      const limit = Number.parseInt(getParamStr(req.query.limit) || '12', 10) || 12;
      const out = await searchPapers(db, config, q, { sources, oaOnly, limit });
      res.json(out);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/fetch', async (req, res) => {
    try {
      const input = String(req.body?.input || '').trim();
      if (!input) {
        res.status(400).json({ error: 'URL, DOI, PMID, or arXiv ID is required' });
        return;
      }
      const folder = String(req.body?.folder || '');
      const hints = req.body?.hints || {};
      const outcome = await fetchPaperByInput(db, storage, config, input, { folder, hints });
      maybeAutoSyncBib();
      broadcast('library_changed', { event: 'fetch', paperId: outcome.paper.id });
      res.json(outcome);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // ---- Citations & Bib Sync ----
  app.get('/api/papers/:id/cite', (req, res) => {
    const paper = db.getPaper(req.params.id);
    if (!paper) {
      res.status(404).json({ error: 'Paper not found' });
      return;
    }
    const style = getParamStr(req.query.style) as CitationStyle | '';
    if (style) {
      res.json({ style, text: formatCitation(paper, style), cite_key: paper.cite_key });
      return;
    }
    res.json({ cite_key: paper.cite_key, formats: exportAllCitations(paper) });
  });

  app.get('/api/bib/export', (_req, res) => {
    const papers = db.listPapers({ folder: '__ALL__' });
    const out = syncBibToPaths(papers, path.join(paths.exportsDir, 'ref.bib'));
    res.download(out.primaryPath, 'ref.bib');
  });

  app.post('/api/bib/sync', (req, res) => {
    try {
      const target = String(req.body?.target || config.bibSyncTarget || '');
      const folder = req.body?.folder !== undefined ? String(req.body.folder) : '__ALL__';
      const papers = db.listPapers({ folder, includeSubfolders: true });
      const result = syncBibToPaths(papers, path.join(paths.exportsDir, 'ref.bib'), target);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // ---- Parent/Child Citation Graph ----
  app.get('/api/papers/:id/graph', async (req, res) => {
    try {
      const paper = db.getPaper(req.params.id);
      if (!paper) {
        res.status(404).json({ error: 'Paper not found' });
        return;
      }
      const limit = Number.parseInt(getParamStr(req.query.limit) || '14', 10) || 14;
      const graph = await fetchCitationGraph(db, config, paper, limit);
      res.json(graph);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // ---- Translate, OCR & PDF2zh ----
  app.post('/api/translate', async (req, res) => {
    try {
      const text = String(req.body?.text || '');
      const targetLang = String(req.body?.targetLang || config.translate.targetLang || 'zh-CN');
      const result = await translateText(text, config, targetLang);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/ocr-translate', async (req, res) => {
    try {
      const imageBase64 = String(req.body?.imageBase64 || '');
      if (!imageBase64) {
        res.status(400).json({ error: 'imageBase64 is required' });
        return;
      }
      const ocrText = await ocrImageBase64Windows(imageBase64);
      let translated = '';
      let provider = 'none';
      if (ocrText.trim()) {
        try {
          const tr = await translateText(ocrText, config, String(req.body?.targetLang || config.translate.targetLang));
          translated = tr.translated;
          provider = tr.provider;
        } catch {
          translated = '';
        }
      }
      res.json({ ocrText, translated, provider });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/papers/:id/bilingual', async (req, res) => {
    try {
      const paper = db.getPaper(req.params.id);
      if (!paper) {
        res.status(404).json({ error: 'Paper not found' });
        return;
      }
      const orig = storage.getPaperOriginalFile(paper) || storage.getPaperAbsoluteFile(paper);
      if (!orig || !orig.toLowerCase().endsWith('.pdf')) {
        res.status(400).json({ error: '仅 PDF 文献支持 PDF2zh 整页双语对照排版' });
        return;
      }
      const out = await runPdf2zhBridge(paper, orig, paths.annotationsDir);
      res.json({
        ...out,
        fileUrl: out.bilingualPath ? `/api/papers/${paper.id}/bilingual-file` : undefined,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/papers/:id/bilingual-file', (req, res) => {
    const file = path.join(paths.annotationsDir, `${req.params.id}_bilingual.pdf`);
    if (!fs.existsSync(file)) {
      res.status(404).json({ error: 'Bilingual PDF not found' });
      return;
    }
    res.sendFile(file);
  });

  // ---- Journal Ranks ----
  app.post('/api/ranks/refresh/:id', async (req, res) => {
    try {
      const paper = db.getPaper(req.params.id);
      if (!paper) {
        res.status(404).json({ error: 'Paper not found' });
        return;
      }
      if (!paper.journal) {
        res.status(400).json({ error: 'Paper has no journal title' });
        return;
      }
      const rank = await lookupJournalRank(db, config, paper.journal);
      if (!rank) {
        res.json({ found: false, paper });
        return;
      }
      const updated = db.updatePaper(paper.id, {
        impact_factor: rank.impact_factor,
        if_5yr: rank.if_5yr,
        jcr_quartile: rank.jcr_quartile,
        cas_division: rank.cas_division,
        cas_top: rank.cas_top,
        chinese_core: rank.chinese_core,
      })!;
      res.json({ found: true, rank, paper: updated });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/ranks/import', (req, res) => {
    try {
      const filePath = String(req.body?.filePath || '');
      if (!filePath || !fs.existsSync(filePath)) {
        res.status(400).json({ error: 'Valid JSON/CSV filePath is required' });
        return;
      }
      const result = importRankTableFromFile(db, filePath);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Config & Data Relocation ----
  app.get('/api/config', (_req, res) => {
    res.json({ config, paths: { dataDir: paths.dataDir, libraryDir: paths.libraryDir, originalsDir: paths.originalsDir, exportsDir: paths.exportsDir } });
  });

  app.patch('/api/config', (req, res) => {
    try {
      config = saveConfig(req.body || {}, paths);
      res.json({ config });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/config/migrate-data', async (req, res) => {
    try {
      const newDir = String(req.body?.newDataDir || '').trim();
      if (!newDir) {
        res.status(400).json({ error: 'newDataDir is required' });
        return;
      }
      await storage.stopWatcher();
      db.close();
      paths = migrateDataDir(newDir, paths);
      config = loadConfig(paths);
      db = new PaperDB(paths);
      storage = new LibraryStorage(db);
      storage.syncLibraryFromDisk();
      storage.startWatcher((ev, rel) => broadcast('library_changed', { event: ev, relPath: rel }));
      broadcast('library_changed', { event: 'data_migrated', dataDir: paths.dataDir });
      res.json({ ok: true, dataDir: paths.dataDir, config });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // ---- Static UI ----
  const uiDistDir = path.join(paths.packageRoot, 'ui', 'dist');
  if (fs.existsSync(uiDistDir)) {
    app.use(express.static(uiDistDir));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(uiDistDir, 'index.html'));
    });
  }

  return {
    app,
    getDb: () => db,
    getStorage: () => storage,
    getConfig: () => config,
    getPaths: () => paths,
    shutdown: async () => {
      await inboxWatcher.close();
      await storage.stopWatcher();
      db.close();
    },
  };
}

export async function startServer(portOverride?: number, appRootOverride?: string) {
  const srv = createServerApp(appRootOverride);
  const port = portOverride || Number(process.env.EASY2PAPER_PORT) || srv.getConfig().port || 37891;
  return new Promise<{ port: number; close: () => Promise<void> }>((resolve, reject) => {
    const server = srv.app.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      console.log(`[Easy2Paper] listening on http://127.0.0.1:${actualPort} (dataDir=${srv.getPaths().dataDir})`);
      resolve({
        port: actualPort,
        close: async () => {
          await srv.shutdown();
          await new Promise<void>((r) => server.close(() => r()));
        },
      });
    });
    server.on('error', reject);
  });
}

// Direct invocation entrypoint
const isDirect = process.argv[1] && path.resolve(process.argv[1]).toLowerCase().includes('server');
if (isDirect) {
  startServer().catch((err) => {
    console.error('[Easy2Paper] Failed to start server:', err);
    process.exit(1);
  });
}
