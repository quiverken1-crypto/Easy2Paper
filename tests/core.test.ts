import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { formatCitation, generateCiteKey, syncBibToPaths } from '../src/core/bridges/citeBridge.js';
import { exportAnnotatedPdfCopy } from '../src/core/bridges/pdfExportBridge.js';
import { lookupJournalRank } from '../src/core/bridges/rankBridge.js';
import { getPaths, loadConfig, migrateDataDir } from '../src/core/config.js';
import { PaperDB } from '../src/core/db.js';
import { LibraryStorage } from '../src/core/storage.js';
import { createServerApp } from '../src/server/index.js';

async function createSamplePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 600]);
  page.drawText('Easy2Paper Sample Biomedical Article', { x: 40, y: 540, size: 14 });
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

describe('Easy2Paper Core & Portable Vault', () => {
  it('stores all data inside EASY2PAPER_ROOT/data and protects read-only originals via SHA-256', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'e2p-test-'));
    try {
      const paths = getPaths(tmpRoot);
      const config = loadConfig(paths);
      const db = new PaperDB(paths);
      const storage = new LibraryStorage(db);

      expect(paths.dataDir).toBe(path.join(tmpRoot, 'data'));
      expect(fs.existsSync(paths.libraryDir)).toBe(true);
      expect(fs.existsSync(paths.originalsDir)).toBe(true);
      expect(fs.existsSync(paths.annotationsDir)).toBe(true);

      // True folder CRUD
      const f1 = storage.createFolder('', '队列研究');
      expect(fs.existsSync(path.join(paths.libraryDir, '队列研究'))).toBe(true);
      const f2 = storage.createFolder(f1.rel_path, 'SII生物标志物');
      expect(fs.existsSync(path.join(paths.libraryDir, '队列研究', 'SII生物标志物'))).toBe(true);

      // Ingest sample PDF
      const pdfBuf = await createSamplePdf();
      const origHash = crypto.createHash('sha256').update(pdfBuf).digest('hex');
      const paper = storage.ingestBuffer(pdfBuf, 'Li2024_EHJ.pdf', f2.rel_path, {
        title: 'Improving cardiovascular risk prediction through machine learning modelling',
        authors: ['Chaiquan Li', 'Xiaofei Liu', 'Peng Shen', 'Pei Gao'],
        year: 2024,
        journal: 'European Heart Journal - Digital Health',
        volume: '5',
        issue: '1',
        pages: '30-40',
        doi: '10.1093/ehjdh/ztad058',
      });

      expect(paper.original_sha256).toBe(origHash);
      expect(paper.cite_key).toBe('li_improving_2024');
      expect(fs.existsSync(path.join(paths.libraryDir, paper.file_rel))).toBe(true);

      // Journal rank offline lookup
      const rank = await lookupJournalRank(db, config, paper.journal);
      expect(rank?.impact_factor).toBe(3.9);
      expect(rank?.jcr_quartile).toBe('Q1');
      const zhRank = await lookupJournalRank(db, config, '中华流行病学杂志');
      expect(zhRank?.chinese_core).toContain('北大核心');

      // Rename paper & folder, move & copy
      const renamed = storage.renamePaper(paper.id, 'Cardiovascular ML Risk Prediction 2024', true);
      expect(renamed.file_rel).toContain('Cardiovascular ML Risk Prediction 2024.pdf');

      const fRenamed = storage.renameFolder('队列研究', '队列与随访');
      expect(fRenamed.rel_path).toBe('队列与随访');
      const reloaded = db.getPaper(paper.id)!;
      expect(reloaded.folder_rel).toBe('队列与随访/SII生物标志物');
      expect(fs.existsSync(path.join(paths.libraryDir, reloaded.file_rel))).toBe(true);

      // Annotations + JSON mirror + annotated PDF export
      db.addAnnotation({
        paper_id: paper.id,
        page: 1,
        kind: 'highlight',
        color: '#fde047',
        payload: { rects: [{ x: 0.1, y: 0.1, w: 0.5, h: 0.04 }] },
      });
      db.addAnnotation({
        paper_id: paper.id,
        page: 1,
        kind: 'note',
        color: '#93c5fd',
        payload: { x: 0.2, y: 0.25, text: 'Key baseline cohort metric' },
      });
      expect(fs.existsSync(path.join(paths.annotationsDir, `${paper.id}.json`))).toBe(true);

      const origFile = storage.getPaperOriginalFile(reloaded)!;
      const exportedPdf = await exportAnnotatedPdfCopy(reloaded, origFile, db.listAnnotations(paper.id), paths.exportsDir);
      expect(fs.existsSync(exportedPdf)).toBe(true);

      // Original backup MUST remain bit-for-bit untouched
      const integrity = storage.verifyOriginalIntegrity(paper.id);
      expect(integrity.valid).toBe(true);
      expect(integrity.actual).toBe(origHash);

      // Copy paper to root folder
      const copies = storage.copyPapers([paper.id], '');
      expect(copies.length).toBe(1);
      expect(copies[0].folder_rel).toBe('');
      expect(copies[0].id).not.toBe(paper.id);
      expect(copies[0].cite_key).not.toBe(paper.cite_key);

      // Chinese paper + WMU Typst & GB/T 7714 formatting + ref.bib sync
      const zhCiteKey = generateCiteKey(
        {
          title: '系统性免疫炎症指数与心血管疾病风险的队列研究',
          authors: ['关羽', '张飞', '赵云', '马超'],
          year: 2025,
          journal: '中华流行病学杂志',
          language: 'zh-CN',
        },
        (k) => db.citeKeyExists(k)
      );
      expect(zhCiteKey).toBe('关羽2025_中华流行病学');

      const zhPaper = storage.createMetadataOnlyPaper('', {
        title: '系统性免疫炎症指数与心血管疾病风险的队列研究',
        authors: ['关羽', '张飞', '赵云', '马超'],
        year: 2025,
        journal: '中华流行病学杂志',
        volume: '42',
        issue: '11',
        pages: '6-9',
        language: 'zh-CN',
      });

      const gbtEn = formatCitation(reloaded, 'gbt7714');
      expect(gbtEn).toContain('et al.');
      expect(gbtEn).toContain('[J]');
      const gbtZh = formatCitation(zhPaper, 'gbt7714');
      expect(gbtZh).toContain('等');
      expect(gbtZh).toContain('[J]');

      const bibTarget = path.join(tmpRoot, 'mock_wmu_thesis', 'references', 'ref.bib');
      const syncRes = syncBibToPaths([reloaded, zhPaper], path.join(paths.exportsDir, 'ref.bib'), bibTarget);
      expect(syncRes.count).toBe(2);
      const bibText = fs.readFileSync(bibTarget, 'utf-8');
      expect(bibText).toContain('language = {en-US}');
      expect(bibText).toContain('language = {zh-CN}');
      expect(bibText).toContain(`@article{${zhPaper.cite_key},`);
      expect(formatCitation(zhPaper, 'typst')).toBe(`@${zhPaper.cite_key}`);

      // Reorder sibling folders persists custom sort order
      storage.createFolder('', 'Alpha');
      storage.createFolder('', 'Beta');
      const reordered = storage.reorderFolders('', ['Beta', 'Alpha', '队列与随访']);
      const rootOrder = reordered.filter((f) => f.parent_rel === '').map((f) => f.name);
      expect(rootOrder.slice(0, 3)).toEqual(['Beta', 'Alpha', '队列与随访']);

      // Subtree suppression check: suppressing a parent folder suppresses nested child file paths
      storage.renameFolder('Alpha', 'Alpha2');
      // Explicitly verify public isSuppressed subtree logic on renamed folder vs untouched sibling
      expect(storage.isSuppressed(path.join(paths.libraryDir, 'Alpha2', 'sub', 'test.pdf'))).toBe(true);
      expect(storage.isSuppressed(path.join(paths.libraryDir, 'Gamma', 'sub', 'test.pdf'))).toBe(false);

      // In-place attachFileToExistingPaper upgrades a paid_link record with SHA-256 original backup
      const metaOnly = storage.createMetadataOnlyPaper('Alpha2', {
        title: 'Paywalled Paper Upgraded Locally',
        authors: ['Jane Doe'],
        year: 2025,
        journal: 'Lancet',
        doi: '10.1016/s0140-6736(25)00001-x',
      });
      expect(metaOnly.file_rel).toBe('');
      expect(metaOnly.access_tier).toBe('paid_link');

      const upgraded = storage.attachFileToExistingPaper(metaOnly.id, pdfBuf, 'Lancet2025.pdf', {
        fileType: 'pdf',
        accessTier: 'free_oa',
      });
      expect(upgraded.id).toBe(metaOnly.id);
      expect(upgraded.file_rel).toContain('Alpha2/Lancet2025.pdf');
      expect(upgraded.access_tier).toBe('free_oa');
      expect(storage.verifyOriginalIntegrity(metaOnly.id).valid).toBe(true);

      // Test data directory relocation
      db.close();
      const relocatedDir = path.join(tmpRoot, 'moved_data');
      const newPaths = migrateDataDir(relocatedDir, paths);
      expect(newPaths.dataDir).toBe(relocatedDir);
      expect(fs.existsSync(path.join(relocatedDir, 'e2p.sqlite'))).toBe(true);
      expect(fs.existsSync(path.join(relocatedDir, 'originals', reloaded.original_rel))).toBe(true);
    } finally {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        // On Windows NTFS, read-only original backups or recently closed SQLite handles may be retained by temp
      }
    }
  });
});

describe('Easy2Paper HTTP API Guards & Attach Endpoint', () => {
  it('validates /api/open-external protocol and upgrades papers via /api/papers/:id/attach', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'e2p-api-test-'));
    const srv = createServerApp(tmpRoot);
    const server = await new Promise<ReturnType<typeof srv.app.listen>>((resolve) => {
      const s = srv.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;
    try {
      // Reject non-http protocols on /api/open-external
      const badResp = await fetch(`${base}/api/open-external`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'file:///C:/Windows/win.ini' }),
      });
      expect(badResp.status).toBe(400);

      // Create metadata-only paper and attach PDF via multipart API
      const meta = srv.getStorage().createMetadataOnlyPaper('', {
        title: 'API Attach Test Paper',
        authors: ['Alice Smith'],
        year: 2026,
      });
      const pdfBuf = await createSamplePdf();
      const fd = new FormData();
      fd.append('file', new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }), 'attached.pdf');
      const attResp = await fetch(`${base}/api/papers/${meta.id}/attach`, {
        method: 'POST',
        body: fd,
      });
      expect(attResp.status).toBe(200);
      const attJson = (await attResp.json()) as { paper: { id: string; file_rel: string; access_tier: string } };
      expect(attJson.paper.id).toBe(meta.id);
      expect(attJson.paper.access_tier).toBe('free_oa');
      expect(attJson.paper.file_rel).toContain('attached.pdf');
      expect(srv.getStorage().verifyOriginalIntegrity(meta.id).valid).toBe(true);

      // Browser Connector endpoint: /api/papers/browser-ingest upgrades existing paper by DOI
      const metaByDoi = srv.getStorage().createMetadataOnlyPaper('', {
        title: 'Connector Upgrade Paper',
        authors: ['Bob Lee'],
        year: 2026,
        doi: '10.9999/easy2paper-connector-test',
        access_tier: 'free_oa',
      });
      const biResp = await fetch(`${base}/api/papers/browser-ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          doi: '10.9999/easy2paper-connector-test',
          pdfBase64: pdfBuf.toString('base64'),
        }),
      });
      expect(biResp.status).toBe(200);
      const biJson = (await biResp.json()) as { ok: boolean; upgraded: boolean; paper: { id: string; file_rel: string } };
      expect(biJson.ok).toBe(true);
      expect(biJson.upgraded).toBe(true);
      expect(biJson.paper.id).toBe(metaByDoi.id);
      expect(biJson.paper.file_rel).toBeTruthy();

      // data/inbox/ auto-capture watcher: drop <paperId>__captured.pdf and assert auto-attach + cleanup
      const inboxTarget = srv.getStorage().createMetadataOnlyPaper('', {
        title: 'Inbox Capture Paper',
        authors: ['Cara Wu'],
        year: 2026,
        access_tier: 'free_oa',
      });
      const inboxFile = path.join(srv.getPaths().inboxDir, `${inboxTarget.id}__captured.pdf`);
      fs.writeFileSync(inboxFile, pdfBuf);
      // Wait for chokidar awaitWriteFinish
      let capturedOk = false;
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 150));
        const p = srv.getDb().getPaper(inboxTarget.id);
        if (p?.file_rel && !fs.existsSync(inboxFile)) {
          capturedOk = true;
          break;
        }
      }
      expect(capturedOk).toBe(true);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await srv.shutdown();
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        // ignore read-only cleanup on Windows
      }
    }
  });
});
