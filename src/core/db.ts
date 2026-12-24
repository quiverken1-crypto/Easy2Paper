import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { nanoid } from 'nanoid';
import { ensureDataDirs, getPaths, type RuntimePaths } from './config.js';
import type {
  AnnotationItem,
  FolderNode,
  JournalRank,
  PaperFilterOptions,
  PaperRecord,
  SnippetItem,
} from './types.js';

export function normalizeJournalKey(name: string): string {
  return (name || '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .replace(/^the\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class PaperDB {
  public readonly db: DatabaseSync;
  public readonly paths: RuntimePaths;

  constructor(paths: RuntimePaths = getPaths()) {
    this.paths = paths;
    ensureDataDirs(paths);
    this.db = new DatabaseSync(paths.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.seedJournalRanksIfEmpty();
  }

  public close(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore
    }
    try {
      this.db.close();
    } catch {
      // ignore
    }
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        rel_path TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        parent_rel TEXT NOT NULL DEFAULT '',
        sort_order INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS papers (
        id TEXT PRIMARY KEY,
        cite_key TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        authors_json TEXT NOT NULL DEFAULT '[]',
        year INTEGER,
        journal TEXT NOT NULL DEFAULT '',
        volume TEXT NOT NULL DEFAULT '',
        issue TEXT NOT NULL DEFAULT '',
        pages TEXT NOT NULL DEFAULT '',
        doi TEXT NOT NULL DEFAULT '',
        pmid TEXT NOT NULL DEFAULT '',
        pmcid TEXT NOT NULL DEFAULT '',
        arxiv_id TEXT NOT NULL DEFAULT '',
        openalex_id TEXT NOT NULL DEFAULT '',
        s2_id TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        pdf_url TEXT NOT NULL DEFAULT '',
        abstract TEXT NOT NULL DEFAULT '',
        language TEXT NOT NULL DEFAULT 'en-US',
        access_tier TEXT NOT NULL DEFAULT 'free_oa',
        folder_rel TEXT NOT NULL DEFAULT '',
        file_rel TEXT NOT NULL DEFAULT '',
        original_rel TEXT NOT NULL DEFAULT '',
        original_sha256 TEXT NOT NULL DEFAULT '',
        file_type TEXT NOT NULL DEFAULT 'pdf',
        impact_factor REAL,
        if_5yr REAL,
        jcr_quartile TEXT NOT NULL DEFAULT '',
        cas_division TEXT NOT NULL DEFAULT '',
        cas_top INTEGER NOT NULL DEFAULT 0,
        chinese_core TEXT NOT NULL DEFAULT '',
        starred INTEGER NOT NULL DEFAULT 0,
        is_read INTEGER NOT NULL DEFAULT 0,
        tags_json TEXT NOT NULL DEFAULT '[]',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS annotations (
        id TEXT PRIMARY KEY,
        paper_id TEXT NOT NULL,
        page INTEGER NOT NULL DEFAULT 1,
        kind TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '#fde047',
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS snippets (
        id TEXT PRIMARY KEY,
        paper_id TEXT NOT NULL,
        page INTEGER,
        kind TEXT NOT NULL,
        text_content TEXT NOT NULL DEFAULT '',
        image_rel TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS citation_edges (
        source_key TEXT NOT NULL,
        target_key TEXT NOT NULL,
        direction TEXT NOT NULL,
        target_meta_json TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        PRIMARY KEY (source_key, target_key, direction)
      );

      CREATE TABLE IF NOT EXISTS journal_ranks (
        norm_name TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        issn TEXT NOT NULL DEFAULT '',
        impact_factor REAL,
        if_5yr REAL,
        jcr_quartile TEXT NOT NULL DEFAULT '',
        cas_division TEXT NOT NULL DEFAULT '',
        cas_top INTEGER NOT NULL DEFAULT 0,
        chinese_core TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'seed',
        updated_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS papers_fts USING fts5(
        paper_id UNINDEXED,
        title,
        authors,
        journal,
        abstract,
        tags,
        note
      );

      CREATE INDEX IF NOT EXISTS idx_papers_folder ON papers(folder_rel);
      CREATE INDEX IF NOT EXISTS idx_papers_doi ON papers(doi);
      CREATE INDEX IF NOT EXISTS idx_papers_pmid ON papers(pmid);
      CREATE INDEX IF NOT EXISTS idx_annotations_paper ON annotations(paper_id);
      CREATE INDEX IF NOT EXISTS idx_snippets_paper ON snippets(paper_id);
    `);
  }

  private seedJournalRanksIfEmpty(): void {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM journal_ranks').get() as { cnt: number };
    if (row && row.cnt > 0) return;
    const seedPath = path.join(this.paths.assetsDir, 'journal_ranks_seed.json');
    if (!fs.existsSync(seedPath)) return;
    try {
      const items = JSON.parse(fs.readFileSync(seedPath, 'utf-8')) as Array<{
        journal: string;
        aliases?: string[];
        issn?: string;
        impact_factor?: number | null;
        if_5yr?: number | null;
        jcr_quartile?: string;
        cas_division?: string;
        cas_top?: boolean;
        chinese_core?: string;
      }>;
      const now = new Date().toISOString();
      const stmt = this.db.prepare(`
        INSERT OR REPLACE INTO journal_ranks
        (norm_name, display_name, issn, impact_factor, if_5yr, jcr_quartile, cas_division, cas_top, chinese_core, source, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed', ?)
      `);
      for (const item of items) {
        const names = [item.journal, ...(item.aliases || [])];
        for (const n of names) {
          const norm = normalizeJournalKey(n);
          if (!norm) continue;
          stmt.run(
            norm,
            item.journal,
            item.issn || '',
            item.impact_factor ?? null,
            item.if_5yr ?? null,
            item.jcr_quartile || '',
            item.cas_division || '',
            item.cas_top ? 1 : 0,
            item.chinese_core || '',
            now
          );
        }
      }
    } catch {
      // ignore seed errors
    }
  }

  // ---------- Folders ----------

  public listFolders(): FolderNode[] {
    const rows = this.db
      .prepare('SELECT * FROM folders ORDER BY parent_rel ASC, sort_order ASC, name ASC')
      .all() as Array<Record<string, unknown>>;
    const countsRaw = this.db
      .prepare('SELECT folder_rel, COUNT(*) as cnt FROM papers GROUP BY folder_rel')
      .all() as Array<{ folder_rel: string; cnt: number }>;
    const countMap = new Map<string, number>();
    for (const c of countsRaw) countMap.set(c.folder_rel, Number(c.cnt));
    return rows.map((r) => ({
      id: String(r.id),
      rel_path: String(r.rel_path),
      name: String(r.name),
      parent_rel: String(r.parent_rel),
      sort_order: Number(r.sort_order ?? 0),
      paper_count: countMap.get(String(r.rel_path)) ?? 0,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    }));
  }

  public getFolderByPath(relPath: string): FolderNode | null {
    const r = this.db.prepare('SELECT * FROM folders WHERE rel_path = ?').get(relPath) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      rel_path: String(r.rel_path),
      name: String(r.name),
      parent_rel: String(r.parent_rel),
      sort_order: Number(r.sort_order ?? 0),
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    };
  }

  public upsertFolder(relPath: string, name: string, parentRel: string, sortOrder?: number): FolderNode {
    const existing = this.getFolderByPath(relPath);
    const now = new Date().toISOString();
    if (existing) {
      const nextSort = sortOrder ?? existing.sort_order;
      this.db
        .prepare('UPDATE folders SET name = ?, parent_rel = ?, sort_order = ?, updated_at = ? WHERE id = ?')
        .run(name, parentRel, nextSort, now, existing.id);
      return { ...existing, name, parent_rel: parentRel, sort_order: nextSort, updated_at: now };
    }
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(sort_order), -1) as m FROM folders WHERE parent_rel = ?')
      .get(parentRel) as { m: number };
    const id = 'fld_' + nanoid(10);
    const order = sortOrder ?? Number(maxRow?.m ?? -1) + 1;
    this.db
      .prepare(
        'INSERT INTO folders (id, rel_path, name, parent_rel, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(id, relPath, name, parentRel, order, now, now);
    return { id, rel_path: relPath, name, parent_rel: parentRel, sort_order: order, created_at: now, updated_at: now };
  }

  // ---------- Papers ----------

  private rowToPaper(r: Record<string, unknown>): PaperRecord {
    let authors: string[] = [];
    let tags: string[] = [];
    try {
      authors = JSON.parse(String(r.authors_json || '[]'));
    } catch {
      authors = [];
    }
    try {
      tags = JSON.parse(String(r.tags_json || '[]'));
    } catch {
      tags = [];
    }
    return {
      id: String(r.id),
      cite_key: String(r.cite_key),
      title: String(r.title),
      authors: Array.isArray(authors) ? authors : [],
      year: r.year === null || r.year === undefined ? null : Number(r.year),
      journal: String(r.journal || ''),
      volume: String(r.volume || ''),
      issue: String(r.issue || ''),
      pages: String(r.pages || ''),
      doi: String(r.doi || ''),
      pmid: String(r.pmid || ''),
      pmcid: String(r.pmcid || ''),
      arxiv_id: String(r.arxiv_id || ''),
      openalex_id: String(r.openalex_id || ''),
      s2_id: String(r.s2_id || ''),
      url: String(r.url || ''),
      pdf_url: String(r.pdf_url || ''),
      abstract: String(r.abstract || ''),
      language: r.language === 'zh-CN' ? 'zh-CN' : 'en-US',
      access_tier: (r.access_tier as PaperRecord['access_tier']) || 'free_oa',
      folder_rel: String(r.folder_rel || ''),
      file_rel: String(r.file_rel || ''),
      original_rel: String(r.original_rel || ''),
      original_sha256: String(r.original_sha256 || ''),
      file_type: (r.file_type as PaperRecord['file_type']) || 'pdf',
      impact_factor: r.impact_factor === null || r.impact_factor === undefined ? null : Number(r.impact_factor),
      if_5yr: r.if_5yr === null || r.if_5yr === undefined ? null : Number(r.if_5yr),
      jcr_quartile: String(r.jcr_quartile || ''),
      cas_division: String(r.cas_division || ''),
      cas_top: Boolean(r.cas_top),
      chinese_core: String(r.chinese_core || ''),
      starred: Boolean(r.starred),
      is_read: Boolean(r.is_read),
      tags: Array.isArray(tags) ? tags : [],
      note: String(r.note || ''),
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    };
  }

  private syncFts(p: PaperRecord): void {
    this.db.prepare('DELETE FROM papers_fts WHERE paper_id = ?').run(p.id);
    this.db
      .prepare(
        'INSERT INTO papers_fts (paper_id, title, authors, journal, abstract, tags, note) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(p.id, p.title, p.authors.join(' '), p.journal, p.abstract, p.tags.join(' '), p.note);
  }

  public insertPaper(paper: PaperRecord): PaperRecord {
    this.db
      .prepare(`
        INSERT INTO papers (
          id, cite_key, title, authors_json, year, journal, volume, issue, pages,
          doi, pmid, pmcid, arxiv_id, openalex_id, s2_id, url, pdf_url, abstract,
          language, access_tier, folder_rel, file_rel, original_rel, original_sha256,
          file_type, impact_factor, if_5yr, jcr_quartile, cas_division, cas_top,
          chinese_core, starred, is_read, tags_json, note, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?
        )
      `)
      .run(
        paper.id,
        paper.cite_key,
        paper.title,
        JSON.stringify(paper.authors),
        paper.year,
        paper.journal,
        paper.volume,
        paper.issue,
        paper.pages,
        paper.doi,
        paper.pmid,
        paper.pmcid,
        paper.arxiv_id,
        paper.openalex_id,
        paper.s2_id,
        paper.url,
        paper.pdf_url,
        paper.abstract,
        paper.language,
        paper.access_tier,
        paper.folder_rel,
        paper.file_rel,
        paper.original_rel,
        paper.original_sha256,
        paper.file_type,
        paper.impact_factor,
        paper.if_5yr,
        paper.jcr_quartile,
        paper.cas_division,
        paper.cas_top ? 1 : 0,
        paper.chinese_core,
        paper.starred ? 1 : 0,
        paper.is_read ? 1 : 0,
        JSON.stringify(paper.tags),
        paper.note,
        paper.created_at,
        paper.updated_at
      );
    this.syncFts(paper);
    return paper;
  }

  public updatePaper(id: string, patch: Partial<PaperRecord>): PaperRecord | null {
    const existing = this.getPaper(id);
    if (!existing) return null;
    const next: PaperRecord = {
      ...existing,
      ...patch,
      id: existing.id,
      updated_at: new Date().toISOString(),
    };
    this.db
      .prepare(`
        UPDATE papers SET
          cite_key = ?, title = ?, authors_json = ?, year = ?, journal = ?,
          volume = ?, issue = ?, pages = ?, doi = ?, pmid = ?, pmcid = ?,
          arxiv_id = ?, openalex_id = ?, s2_id = ?, url = ?, pdf_url = ?,
          abstract = ?, language = ?, access_tier = ?, folder_rel = ?,
          file_rel = ?, original_rel = ?, original_sha256 = ?, file_type = ?,
          impact_factor = ?, if_5yr = ?, jcr_quartile = ?, cas_division = ?,
          cas_top = ?, chinese_core = ?, starred = ?, is_read = ?,
          tags_json = ?, note = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        next.cite_key,
        next.title,
        JSON.stringify(next.authors),
        next.year,
        next.journal,
        next.volume,
        next.issue,
        next.pages,
        next.doi,
        next.pmid,
        next.pmcid,
        next.arxiv_id,
        next.openalex_id,
        next.s2_id,
        next.url,
        next.pdf_url,
        next.abstract,
        next.language,
        next.access_tier,
        next.folder_rel,
        next.file_rel,
        next.original_rel,
        next.original_sha256,
        next.file_type,
        next.impact_factor,
        next.if_5yr,
        next.jcr_quartile,
        next.cas_division,
        next.cas_top ? 1 : 0,
        next.chinese_core,
        next.starred ? 1 : 0,
        next.is_read ? 1 : 0,
        JSON.stringify(next.tags),
        next.note,
        next.updated_at,
        id
      );
    this.syncFts(next);
    return next;
  }

  public getPaper(idOrKey: string): PaperRecord | null {
    const r = this.db
      .prepare('SELECT * FROM papers WHERE id = ? OR cite_key = ?')
      .get(idOrKey, idOrKey) as Record<string, unknown> | undefined;
    return r ? this.rowToPaper(r) : null;
  }

  public findPaperByIdentifier(opts: { doi?: string; pmid?: string; arxiv_id?: string; file_rel?: string }): PaperRecord | null {
    if (opts.doi) {
      const cleanDoi = opts.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').trim().toLowerCase();
      if (cleanDoi) {
        const r = this.db
          .prepare('SELECT * FROM papers WHERE LOWER(doi) = ? LIMIT 1')
          .get(cleanDoi) as Record<string, unknown> | undefined;
        if (r) return this.rowToPaper(r);
      }
    }
    if (opts.pmid) {
      const r = this.db
        .prepare('SELECT * FROM papers WHERE pmid = ? LIMIT 1')
        .get(opts.pmid.trim()) as Record<string, unknown> | undefined;
      if (r) return this.rowToPaper(r);
    }
    if (opts.arxiv_id) {
      const r = this.db
        .prepare('SELECT * FROM papers WHERE arxiv_id = ? LIMIT 1')
        .get(opts.arxiv_id.trim()) as Record<string, unknown> | undefined;
      if (r) return this.rowToPaper(r);
    }
    if (opts.file_rel) {
      const r = this.db
        .prepare('SELECT * FROM papers WHERE file_rel = ? LIMIT 1')
        .get(opts.file_rel) as Record<string, unknown> | undefined;
      if (r) return this.rowToPaper(r);
    }
    return null;
  }

  public deletePaperRow(id: string): void {
    this.db.prepare('DELETE FROM papers_fts WHERE paper_id = ?').run(id);
    this.db.prepare('DELETE FROM papers WHERE id = ?').run(id);
  }

  public listPapers(filter: PaperFilterOptions = {}): PaperRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filter.folder !== undefined && filter.folder !== '__ALL__') {
      if (filter.includeSubfolders && filter.folder !== '') {
        clauses.push('(folder_rel = ? OR folder_rel LIKE ?)');
        params.push(filter.folder, `${filter.folder}/%`);
      } else {
        clauses.push('folder_rel = ?');
        params.push(filter.folder);
      }
    }
    if (filter.starred === true) {
      clauses.push('starred = 1');
    }
    if (filter.isRead === true) {
      clauses.push('is_read = 1');
    } else if (filter.isRead === false) {
      clauses.push('is_read = 0');
    }
    if (typeof filter.minIf === 'number' && !Number.isNaN(filter.minIf)) {
      clauses.push('impact_factor >= ?');
      params.push(filter.minIf);
    }
    if (filter.quartile) {
      clauses.push('UPPER(jcr_quartile) = ?');
      params.push(filter.quartile.toUpperCase());
    }
    if (filter.casDivision) {
      clauses.push('cas_division = ?');
      params.push(filter.casDivision);
    }
    if (filter.q && filter.q.trim()) {
      const rawQ = filter.q.trim();
      const likeQ = `%${rawQ}%`;
      // Match both LIKE (handles CJK & partial substrings reliably) and FTS
      clauses.push(
        '(title LIKE ? OR authors_json LIKE ? OR journal LIKE ? OR abstract LIKE ? OR doi LIKE ? OR cite_key LIKE ? OR tags_json LIKE ? OR note LIKE ?)'
      );
      params.push(likeQ, likeQ, likeQ, likeQ, likeQ, likeQ, likeQ, likeQ);
    }

    let orderBy = 'created_at DESC';
    switch (filter.sort) {
      case 'year_desc':
        orderBy = 'COALESCE(year, 0) DESC, created_at DESC';
        break;
      case 'if_desc':
        orderBy = 'COALESCE(impact_factor, -1) DESC, COALESCE(year, 0) DESC';
        break;
      case 'title_asc':
        orderBy = 'LOWER(title) ASC';
        break;
      case 'updated_desc':
        orderBy = 'updated_at DESC';
        break;
      default:
        orderBy = 'created_at DESC';
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM papers ${whereSql} ORDER BY ${orderBy}`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToPaper(r));
  }

  public citeKeyExists(key: string): boolean {
    const r = this.db.prepare('SELECT 1 FROM papers WHERE cite_key = ? LIMIT 1').get(key);
    return Boolean(r);
  }

  public countPapers(): number {
    const r = this.db.prepare('SELECT COUNT(*) as cnt FROM papers').get() as { cnt: number };
    return Number(r?.cnt ?? 0);
  }

  // ---------- Annotations (with JSON mirror in data/annotations/<id>.json) ----------

  private writeAnnotationMirror(paperId: string): void {
    const items = this.listAnnotations(paperId);
    const outPath = path.join(this.paths.annotationsDir, `${paperId}.json`);
    fs.writeFileSync(outPath, JSON.stringify({ paper_id: paperId, updated_at: new Date().toISOString(), items }, null, 2), 'utf-8');
  }

  public listAnnotations(paperId: string): AnnotationItem[] {
    const rows = this.db
      .prepare('SELECT * FROM annotations WHERE paper_id = ? ORDER BY page ASC, created_at ASC')
      .all(paperId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      paper_id: String(r.paper_id),
      page: Number(r.page),
      kind: r.kind as AnnotationItem['kind'],
      color: String(r.color || '#fde047'),
      payload: (() => {
        try {
          return JSON.parse(String(r.payload_json || '{}'));
        } catch {
          return {};
        }
      })(),
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    }));
  }

  public addAnnotation(item: Omit<AnnotationItem, 'id' | 'created_at' | 'updated_at'> & { id?: string }): AnnotationItem {
    const now = new Date().toISOString();
    const id = item.id || 'ann_' + nanoid(10);
    this.db
      .prepare(
        'INSERT INTO annotations (id, paper_id, page, kind, color, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(id, item.paper_id, item.page, item.kind, item.color, JSON.stringify(item.payload), now, now);
    this.writeAnnotationMirror(item.paper_id);
    return {
      id,
      paper_id: item.paper_id,
      page: item.page,
      kind: item.kind,
      color: item.color,
      payload: item.payload,
      created_at: now,
      updated_at: now,
    };
  }

  public deleteAnnotation(paperId: string, annId: string): boolean {
    const info = this.db
      .prepare('DELETE FROM annotations WHERE id = ? AND paper_id = ?')
      .run(annId, paperId);
    this.writeAnnotationMirror(paperId);
    return Number(info.changes) > 0;
  }

  // ---------- Snippets ----------

  public listSnippets(paperId: string): SnippetItem[] {
    const rows = this.db
      .prepare('SELECT * FROM snippets WHERE paper_id = ? ORDER BY created_at DESC')
      .all(paperId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      paper_id: String(r.paper_id),
      page: r.page === null || r.page === undefined ? null : Number(r.page),
      kind: r.kind === 'image' ? 'image' : 'text',
      text_content: String(r.text_content || ''),
      image_rel: String(r.image_rel || ''),
      note: String(r.note || ''),
      created_at: String(r.created_at),
    }));
  }

  public addSnippet(s: Omit<SnippetItem, 'id' | 'created_at'>): SnippetItem {
    const id = 'snp_' + nanoid(10);
    const now = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO snippets (id, paper_id, page, kind, text_content, image_rel, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(id, s.paper_id, s.page, s.kind, s.text_content, s.image_rel, s.note, now);
    return { id, ...s, created_at: now };
  }

  public deleteSnippet(paperId: string, snipId: string): SnippetItem | null {
    const row = this.db
      .prepare('SELECT * FROM snippets WHERE id = ? AND paper_id = ?')
      .get(snipId, paperId) as Record<string, unknown> | undefined;
    if (!row) return null;
    this.db.prepare('DELETE FROM snippets WHERE id = ? AND paper_id = ?').run(snipId, paperId);
    return {
      id: String(row.id),
      paper_id: String(row.paper_id),
      page: row.page === null || row.page === undefined ? null : Number(row.page),
      kind: row.kind === 'image' ? 'image' : 'text',
      text_content: String(row.text_content || ''),
      image_rel: String(row.image_rel || ''),
      note: String(row.note || ''),
      created_at: String(row.created_at),
    };
  }

  // ---------- Citation edges cache ----------

  public saveCitationEdges(
    sourceKey: string,
    direction: 'parent' | 'child',
    items: Array<{ target_key: string; meta: Record<string, unknown> }>
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare('DELETE FROM citation_edges WHERE source_key = ? AND direction = ?')
      .run(sourceKey, direction);
    const stmt = this.db.prepare(
      'INSERT OR REPLACE INTO citation_edges (source_key, target_key, direction, target_meta_json, fetched_at) VALUES (?, ?, ?, ?, ?)'
    );
    for (const item of items) {
      stmt.run(sourceKey, item.target_key, direction, JSON.stringify(item.meta), now);
    }
  }

  public getCitationEdges(sourceKey: string): Array<{ direction: 'parent' | 'child'; target_key: string; meta: Record<string, unknown> }> {
    const rows = this.db
      .prepare('SELECT direction, target_key, target_meta_json FROM citation_edges WHERE source_key = ?')
      .all(sourceKey) as Array<{ direction: string; target_key: string; target_meta_json: string }>;
    return rows.map((r) => ({
      direction: r.direction === 'child' ? 'child' : 'parent',
      target_key: r.target_key,
      meta: JSON.parse(r.target_meta_json || '{}'),
    }));
  }

  // ---------- Journal ranks ----------

  public getJournalRank(journalName: string, issn?: string): JournalRank | null {
    const norm = normalizeJournalKey(journalName);
    let r: Record<string, unknown> | undefined;
    if (norm) {
      r = this.db.prepare('SELECT * FROM journal_ranks WHERE norm_name = ? LIMIT 1').get(norm) as
        | Record<string, unknown>
        | undefined;
    }
    if (!r && issn) {
      const cleanIssn = issn.trim();
      if (cleanIssn) {
        r = this.db.prepare('SELECT * FROM journal_ranks WHERE issn = ? LIMIT 1').get(cleanIssn) as
          | Record<string, unknown>
          | undefined;
      }
    }
    if (!r) return null;
    return {
      norm_name: String(r.norm_name),
      display_name: String(r.display_name),
      issn: String(r.issn || ''),
      impact_factor: r.impact_factor === null || r.impact_factor === undefined ? null : Number(r.impact_factor),
      if_5yr: r.if_5yr === null || r.if_5yr === undefined ? null : Number(r.if_5yr),
      jcr_quartile: String(r.jcr_quartile || ''),
      cas_division: String(r.cas_division || ''),
      cas_top: Boolean(r.cas_top),
      chinese_core: String(r.chinese_core || ''),
      source: String(r.source || ''),
      updated_at: String(r.updated_at),
    };
  }

  public upsertJournalRank(rank: JournalRank): void {
    const norm = normalizeJournalKey(rank.norm_name || rank.display_name);
    if (!norm) return;
    this.db
      .prepare(`
        INSERT OR REPLACE INTO journal_ranks
        (norm_name, display_name, issn, impact_factor, if_5yr, jcr_quartile, cas_division, cas_top, chinese_core, source, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        norm,
        rank.display_name,
        rank.issn || '',
        rank.impact_factor ?? null,
        rank.if_5yr ?? null,
        rank.jcr_quartile || '',
        rank.cas_division || '',
        rank.cas_top ? 1 : 0,
        rank.chinese_core || '',
        rank.source || 'manual',
        rank.updated_at || new Date().toISOString()
      );
  }
}
