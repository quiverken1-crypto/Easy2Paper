#!/usr/bin/env node
import { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import { getPaths, loadConfig, migrateDataDir, saveConfig } from '../core/config.js';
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
import { lookupJournalRank } from '../core/bridges/rankBridge.js';
import { searchPapers } from '../core/bridges/searchBridge.js';
import { translateText } from '../core/bridges/translateBridge.js';
import { startServer } from '../server/index.js';
import type { AnnotationKind, PaperRecord } from '../core/types.js';

function withContext<T>(fn: (ctx: { db: PaperDB; storage: LibraryStorage; config: ReturnType<typeof loadConfig>; paths: ReturnType<typeof getPaths> }) => Promise<T> | T): Promise<T> {
  const paths = getPaths();
  const config = loadConfig(paths);
  const db = new PaperDB(paths);
  const storage = new LibraryStorage(db);
  return Promise.resolve(fn({ db, storage, config, paths })).finally(() => {
    db.close();
  });
}

function printOut(data: unknown, asJson: boolean, humanFn?: () => void): void {
  if (asJson) {
    process.stdout.write(JSON.stringify(data, null, 2) + '\n');
  } else if (humanFn) {
    humanFn();
  } else {
    console.log(data);
  }
}

const program = new Command();
program
  .name('e2p')
  .description('Easy2Paper CLI - 开源文献检索、链接获取、真文件夹管理、阅读批注、引文图谱与 Typst 论文桥')
  .version('0.1.0')
  .option('--json', 'Output machine-readable JSON');

const isJson = () => Boolean(program.opts().json);

// ---- Serve ----
program
  .command('serve')
  .description('启动 Easy2Paper 本地桥接与界面服务')
  .option('-p, --port <port>', '监听端口')
  .action(async (opts) => {
    const port = opts.port ? Number.parseInt(opts.port, 10) : undefined;
    await startServer(port);
  });

// ---- Search ----
program
  .command('search <query>')
  .description('跨源免费聚合检索文献（PubMed/EuropePMC, OpenAlex, Semantic Scholar, arXiv）')
  .option('-s, --source <sources>', '逗号分隔数据源，如 pubmed,openalex,s2,arxiv')
  .option('--oa-only', '仅返回免费开放全文或网页可读文献')
  .option('-n, --limit <n>', '每个源最大返回数', '10')
  .action(async (query, opts) => {
    await withContext(async ({ db, config }) => {
      const sources = opts.source ? String(opts.source).split(',').map((s) => s.trim()) : undefined;
      const out = await searchPapers(db, config, query, {
        sources,
        oaOnly: Boolean(opts.oaOnly),
        limit: Number.parseInt(opts.limit, 10) || 10,
      });
      printOut(out, isJson(), () => {
        console.log(`共找到 ${out.results.length} 条去重文献：`);
        for (const r of out.results) {
          const rankTag = r.rank?.impact_factor != null ? `[IF ${r.rank.impact_factor}${r.rank.cas_division ? ' ' + r.rank.cas_division : ''}]` : '';
          const tierTag = r.access_tier === 'free_oa' ? '[OA PDF]' : r.access_tier === 'free_web' ? '[网页可读]' : '[需订阅/网页]';
          console.log(`- ${tierTag} ${rankTag} (${r.year || '?'}) ${r.title}`);
          console.log(`  ${r.journal || '-'} | DOI: ${r.doi || '-'} | PMID: ${r.pmid || '-'} | 来源: ${r.sources.join(',')}`);
        }
        if (Object.keys(out.errors).length > 0) {
          console.error('部分数据源提示:', out.errors);
        }
      });
    });
  });

// ---- Fetch ----
program
  .command('fetch <urlOrId>')
  .description('给定 URL / DOI / PMID / PMCID / arXiv ID，自动嗅探获取免费 PDF、网页快照或元数据与直链')
  .option('-f, --folder <folder>', '目标文件夹相对路径', '')
  .action(async (urlOrId, opts) => {
    await withContext(async ({ db, storage, config, paths }) => {
      const outcome = await fetchPaperByInput(db, storage, config, urlOrId, { folder: opts.folder });
      if (config.autoSyncBib && config.bibSyncTarget) {
        syncBibToPaths(db.listPapers({ folder: '__ALL__' }), path.join(paths.exportsDir, 'ref.bib'), config.bibSyncTarget);
      }
      printOut(outcome, isJson(), () => {
        console.log(`[${outcome.access_tier}] ${outcome.message}`);
        console.log(`  ID: ${outcome.paper.id} | @${outcome.paper.cite_key}`);
        console.log(`  标题: ${outcome.paper.title}`);
        console.log(`  期刊: ${outcome.paper.journal || '-'} | IF: ${outcome.paper.impact_factor ?? '-'} | ${outcome.paper.cas_division || outcome.paper.jcr_quartile || '-'}`);
        if (outcome.paper.file_rel) console.log(`  文件: data/library/${outcome.paper.file_rel}`);
        if (outcome.web_url) console.log(`  网页: ${outcome.web_url}`);
      });
    });
  });

// ---- Import ----
program
  .command('import <targetPath>')
  .description('导入本地 PDF / HTML / Markdown / 图片 文件或整个文件夹（自动备份只读原件）')
  .option('-f, --folder <folder>', '目标文件夹相对路径', '')
  .action(async (targetPath, opts) => {
    await withContext(async ({ storage }) => {
      const abs = path.resolve(targetPath);
      if (!fs.existsSync(abs)) throw new Error(`路径不存在: ${abs}`);
      const imported: PaperRecord[] = [];
      const ingestOne = (fileAbs: string, folderRel: string) => {
        const buf = fs.readFileSync(fileAbs);
        const name = path.basename(fileAbs);
        imported.push(storage.ingestBuffer(buf, name, folderRel));
      };
      if (fs.statSync(abs).isDirectory()) {
        const walk = (dir: string, relBase: string) => {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(p, relBase ? `${relBase}/${entry.name}` : entry.name);
            else if (/\.(pdf|html|htm|md|txt|png|jpg|jpeg|webp)$/i.test(entry.name)) {
              ingestOne(p, relBase);
            }
          }
        };
        walk(abs, opts.folder || path.basename(abs));
      } else {
        ingestOne(abs, opts.folder || '');
      }
      printOut({ count: imported.length, papers: imported }, isJson(), () => {
        console.log(`已导入 ${imported.length} 份文献，并锁存只读原件备份。`);
        for (const p of imported) console.log(`- ${p.id} (@${p.cite_key}) -> ${p.file_rel}`);
      });
    });
  });

// ---- List papers ----
program
  .command('ls [folder]')
  .description('列出文库中的文献（默认列出全部）')
  .option('-q, --query <text>', '关键词筛选')
  .option('--starred', '仅看星标')
  .option('--unread', '仅看未读')
  .option('--read', '仅看已读')
  .option('--quartile <q>', 'JCR 分区筛选，如 Q1')
  .option('--min-if <if>', '最低影响因子')
  .action(async (folder, opts) => {
    await withContext(async ({ db, storage }) => {
      storage.syncLibraryFromDisk();
      const papers = db.listPapers({
        folder: folder !== undefined ? folder : '__ALL__',
        includeSubfolders: true,
        q: opts.query,
        starred: opts.starred ? true : undefined,
        isRead: opts.unread ? false : opts.read ? true : undefined,
        quartile: opts.quartile,
        minIf: opts.minIf ? Number.parseFloat(opts.minIf) : undefined,
      });
      printOut({ total: papers.length, papers }, isJson(), () => {
        console.log(`共 ${papers.length} 篇文献：`);
        for (const p of papers) {
          const star = p.starred ? '★' : ' ';
          const read = p.is_read ? '已读' : '未读';
          const rank = p.impact_factor != null ? `IF ${p.impact_factor}` : '';
          console.log(`${star} [${read}] ${p.id} @${p.cite_key} ${rank} ${p.jcr_quartile} | ${p.title}`);
        }
      });
    });
  });

// ---- Folder commands ----
const folderCmd = program.command('folder').description('真物理文件夹管理（同步硬盘 data/library/）');
folderCmd.command('list').action(async () => {
  await withContext(({ db, storage }) => {
    storage.syncLibraryFromDisk();
    const folders = db.listFolders();
    printOut({ folders }, isJson(), () => {
      for (const f of folders) console.log(`- ${f.rel_path} (${f.paper_count ?? 0} 篇)`);
    });
  });
});
folderCmd.command('create <name>').option('-p, --parent <rel>', '父目录', '').action(async (name, opts) => {
  await withContext(({ storage }) => {
    const folder = storage.createFolder(opts.parent, name);
    printOut({ folder }, isJson(), () => console.log(`已创建文件夹: ${folder.rel_path}`));
  });
});
folderCmd.command('rename <relPath> <newName>').action(async (relPath, newName) => {
  await withContext(({ storage }) => {
    const folder = storage.renameFolder(relPath, newName);
    printOut({ folder }, isJson(), () => console.log(`已重命名文件夹为: ${folder.rel_path}`));
  });
});
folderCmd.command('mv <srcRel> <targetParentRel>').action(async (srcRel, targetParentRel) => {
  await withContext(({ storage }) => {
    const folder = storage.moveFolder(srcRel, targetParentRel);
    printOut({ folder }, isJson(), () => console.log(`已移动文件夹至: ${folder.rel_path}`));
  });
});
folderCmd.command('rm <relPath>').action(async (relPath) => {
  await withContext(({ storage }) => {
    const res = storage.deleteFolder(relPath);
    printOut({ ok: true, ...res }, isJson(), () => console.log(`已删除文件夹 ${relPath}（含 ${res.deletedPapers} 篇文献）`));
  });
});

// ---- Paper commands ----
const paperCmd = program.command('paper').description('单篇或批量文献操作');
paperCmd.command('info <idOrKey>').action(async (idOrKey) => {
  await withContext(({ db, storage }) => {
    const paper = db.getPaper(idOrKey);
    if (!paper) throw new Error(`未找到文献: ${idOrKey}`);
    const integrity = paper.original_rel ? storage.verifyOriginalIntegrity(paper.id) : null;
    printOut({ paper, integrity }, isJson());
  });
});
paperCmd.command('rename <idOrKey> <newTitle>').action(async (idOrKey, newTitle) => {
  await withContext(({ storage }) => {
    const paper = storage.renamePaper(idOrKey, newTitle, true);
    printOut({ paper }, isJson(), () => console.log(`已重命名: ${paper.title} -> ${paper.file_rel}`));
  });
});
paperCmd.command('mv <idOrKey> <targetFolder>').action(async (idOrKey, targetFolder) => {
  await withContext(({ storage }) => {
    const moved = storage.movePapers([idOrKey], targetFolder);
    printOut({ papers: moved }, isJson(), () => console.log(`已移动至: ${targetFolder || '/'}`));
  });
});
paperCmd.command('cp <idOrKey> <targetFolder>').action(async (idOrKey, targetFolder) => {
  await withContext(({ storage }) => {
    const copies = storage.copyPapers([idOrKey], targetFolder);
    printOut({ papers: copies }, isJson(), () => console.log(`已复制 ${copies.length} 篇至: ${targetFolder || '/'}`));
  });
});
paperCmd.command('star <idOrKey>').action(async (idOrKey) => {
  await withContext(({ db }) => {
    const p = db.getPaper(idOrKey);
    if (!p) throw new Error(`未找到文献: ${idOrKey}`);
    const updated = db.updatePaper(p.id, { starred: true });
    printOut({ paper: updated }, isJson(), () => console.log(`已标星: ${p.cite_key}`));
  });
});
paperCmd.command('unstar <idOrKey>').action(async (idOrKey) => {
  await withContext(({ db }) => {
    const p = db.getPaper(idOrKey);
    if (!p) throw new Error(`未找到文献: ${idOrKey}`);
    const updated = db.updatePaper(p.id, { starred: false });
    printOut({ paper: updated }, isJson(), () => console.log(`已取消星标: ${p.cite_key}`));
  });
});
paperCmd.command('read <idOrKey>').action(async (idOrKey) => {
  await withContext(({ db }) => {
    const p = db.getPaper(idOrKey);
    if (!p) throw new Error(`未找到文献: ${idOrKey}`);
    const updated = db.updatePaper(p.id, { is_read: true });
    printOut({ paper: updated }, isJson(), () => console.log(`已标为已读: ${p.cite_key}`));
  });
});
paperCmd.command('unread <idOrKey>').action(async (idOrKey) => {
  await withContext(({ db }) => {
    const p = db.getPaper(idOrKey);
    if (!p) throw new Error(`未找到文献: ${idOrKey}`);
    const updated = db.updatePaper(p.id, { is_read: false });
    printOut({ paper: updated }, isJson(), () => console.log(`已标为未读: ${p.cite_key}`));
  });
});
paperCmd.command('rm <idOrKey>').action(async (idOrKey) => {
  await withContext(({ storage }) => {
    const count = storage.deletePapers([idOrKey]);
    printOut({ deleted: count }, isJson(), () => console.log(`已删除 ${count} 篇文献`));
  });
});

// ---- Rank ----
const rankCmd = program.command('rank').description('影响因子与分区查询/刷新');
rankCmd.command('lookup <journal>').action(async (journal) => {
  await withContext(async ({ db, config }) => {
    const rank = await lookupJournalRank(db, config, journal);
    printOut({ rank }, isJson(), () => {
      if (!rank) console.log(`未查到期刊 "${journal}"（可在设置中填入 easyScholar Key 或导入 CSV）`);
      else console.log(`${rank.display_name}: IF ${rank.impact_factor ?? '-'} | 5yr ${rank.if_5yr ?? '-'} | JCR ${rank.jcr_quartile || '-'} | 中科院 ${rank.cas_division || '-'}${rank.cas_top ? ' Top' : ''} ${rank.chinese_core || ''}`);
    });
  });
});

// ---- Cite & Bib ----
program
  .command('cite <idOrKey>')
  .description('输出引用格式（typst, gbt7714, bibtex, apa, ama, ieee, ris）')
  .option('-s, --style <style>', '引用格式')
  .action(async (idOrKey, opts) => {
    await withContext(({ db }) => {
      const p = db.getPaper(idOrKey);
      if (!p) throw new Error(`未找到文献: ${idOrKey}`);
      if (opts.style) {
        const text = formatCitation(p, opts.style as CitationStyle);
        printOut({ style: opts.style, cite_key: p.cite_key, text }, isJson(), () => console.log(text));
      } else {
        const formats = exportAllCitations(p);
        printOut({ cite_key: p.cite_key, formats }, isJson(), () => {
          console.log(`Typst:   ${formats.typst}`);
          console.log(`GB/T:    ${formats.gbt7714}`);
          console.log(`\n${formats.bibtex}`);
        });
      }
    });
  });

const bibCmd = program.command('bib').description('BibTeX 导出与温医大/VS Code 论文同步');
bibCmd
  .command('sync')
  .option('-t, --target <file>', '外部 ref.bib 目标路径')
  .option('-f, --folder <folder>', '仅导出指定文件夹（含子目录）')
  .action(async (opts) => {
    await withContext(({ db, config, paths }) => {
      const papers = db.listPapers({ folder: opts.folder ?? '__ALL__', includeSubfolders: true });
      const res = syncBibToPaths(papers, path.join(paths.exportsDir, 'ref.bib'), opts.target || config.bibSyncTarget);
      printOut({ ok: true, ...res }, isJson(), () => {
        console.log(`已同步 ${res.count} 篇文献至 ${res.primaryPath}`);
        if (res.targetPath) console.log(`同时写入论文库: ${res.targetPath}`);
      });
    });
  });

// ---- Graph ----
program
  .command('graph <idOrKey>')
  .description('展开文献的父引用（References）与子被引（Cited By）链网')
  .option('-n, --limit <n>', '每个方向最多节点数', '12')
  .action(async (idOrKey, opts) => {
    await withContext(async ({ db, config }) => {
      const p = db.getPaper(idOrKey);
      if (!p) throw new Error(`未找到文献: ${idOrKey}`);
      const graph = await fetchCitationGraph(db, config, p, Number.parseInt(opts.limit, 10) || 12);
      printOut(graph, isJson(), () => {
        console.log(`中心文献: ${graph.center.title}`);
        console.log(`父文献（引用了 ${graph.parents.length} 篇）：`);
        for (const n of graph.parents) console.log(`  ↑ (${n.year || '?'}) ${n.title} | DOI: ${n.doi || '-'}`);
        console.log(`子文献（被引用 ${graph.children.length} 篇）：`);
        for (const n of graph.children) console.log(`  ↓ (${n.year || '?'}) ${n.title} | DOI: ${n.doi || '-'}`);
      });
    });
  });

// ---- Annotate & Snippet ----
const annCmd = program.command('annotate').description('批注管理与带痕迹 PDF 副本导出');
annCmd.command('list <idOrKey>').action(async (idOrKey) => {
  await withContext(({ db }) => {
    const p = db.getPaper(idOrKey);
    if (!p) throw new Error(`未找到文献: ${idOrKey}`);
    const items = db.listAnnotations(p.id);
    printOut({ items }, isJson(), () => console.log(`共 ${items.length} 条批注痕迹`));
  });
});
annCmd
  .command('add <idOrKey>')
  .requiredOption('-p, --page <n>', '页码', '1')
  .requiredOption('-k, --kind <kind>', 'highlight|ink|note|image|link', 'note')
  .option('-t, --text <text>', '批注文字')
  .option('-c, --color <hex>', '颜色', '#fde047')
  .action(async (idOrKey, opts) => {
    await withContext(({ db }) => {
      const p = db.getPaper(idOrKey);
      if (!p) throw new Error(`未找到文献: ${idOrKey}`);
      const item = db.addAnnotation({
        paper_id: p.id,
        page: Number.parseInt(opts.page, 10) || 1,
        kind: opts.kind as AnnotationKind,
        color: opts.color,
        payload: { text: opts.text || '', x: 0.1, y: 0.1 },
      });
      printOut({ item }, isJson(), () => console.log(`已保存批注 ${item.id}（原件未改动）`));
    });
  });
annCmd.command('export-pdf <idOrKey>').action(async (idOrKey) => {
  await withContext(async ({ db, storage, paths }) => {
    const p = db.getPaper(idOrKey);
    if (!p) throw new Error(`未找到文献: ${idOrKey}`);
    const orig = storage.getPaperOriginalFile(p) || storage.getPaperAbsoluteFile(p);
    if (!orig) throw new Error('该文献无本地 PDF 文件');
    const outPath = await exportAnnotatedPdfCopy(p, orig, db.listAnnotations(p.id), paths.exportsDir);
    printOut({ path: outPath }, isJson(), () => console.log(`已导出带标注 PDF 副本: ${outPath}`));
  });
});

// ---- Translate ----
program
  .command('translate <text>')
  .description('快速学术翻译（支持免费直连或配置 OpenAI/DeepL）')
  .option('--to <lang>', '目标语言', 'zh-CN')
  .action(async (text, opts) => {
    await withContext(async ({ config }) => {
      const res = await translateText(text, config, opts.to);
      printOut(res, isJson(), () => console.log(`[${res.provider}] ${res.translated}`));
    });
  });

// ---- Config ----
const cfgCmd = program.command('config').description('软件便携路径与外部接口配置');
cfgCmd.command('show').action(async () => {
  await withContext(({ config, paths }) => printOut({ config, paths }, isJson()));
});
cfgCmd.command('set <key> <value>').action(async (key, value) => {
  await withContext(({ paths }) => {
    const parsedVal = value === 'true' ? true : value === 'false' ? false : /^\d+$/.test(value) ? Number(value) : value;
    const next = saveConfig({ [key]: parsedVal } as Record<string, unknown>, paths);
    printOut({ ok: true, config: next }, isJson(), () => console.log(`已更新配置 ${key}`));
  });
});
cfgCmd.command('migrate-data <newDataDir>').action(async (newDataDir) => {
  const paths = migrateDataDir(newDataDir, getPaths());
  printOut({ ok: true, dataDir: paths.dataDir }, isJson(), () => console.log(`数据目录已迁移至: ${paths.dataDir}`));
});

// ---- VS Code Thesis Bridge ----
const vscCmd = program.command('vscode').description('VS Code 学术写作模板桥接接口');
vscCmd
  .command('link-thesis <thesisDir>')
  .description('自动绑定学校 Typst/LaTeX 论文目录（如温医大本科毕业论文），实时同步 ref.bib 并写入接口清单')
  .action(async (thesisDir) => {
    await withContext(({ db, paths }) => {
      const resolved = path.resolve(thesisDir);
      if (!fs.existsSync(resolved)) throw new Error(`目录不存在: ${resolved}`);
      const candidateBib = path.join(resolved, 'references', 'ref.bib');
      const bibTarget = fs.existsSync(candidateBib) ? candidateBib : path.join(resolved, 'ref.bib');
      saveConfig({ bibSyncTarget: bibTarget, autoSyncBib: true }, paths);
      const manifestDir = path.join(resolved, '.vscode');
      fs.mkdirSync(manifestDir, { recursive: true });
      const manifest = {
        tool: 'Easy2Paper',
        version: '0.1.0',
        cli: path.join(paths.packageRoot, 'e2p.cmd'),
        apiBase: 'http://127.0.0.1:37891',
        bibTarget,
        citeSyntax: fs.existsSync(path.join(resolved, 'thesis.typ')) ? 'typst' : 'latex',
        dataDir: paths.dataDir,
      };
      fs.writeFileSync(path.join(manifestDir, 'easy2paper.json'), JSON.stringify(manifest, null, 2), 'utf-8');
      const syncRes = syncBibToPaths(db.listPapers({ folder: '__ALL__' }), path.join(paths.exportsDir, 'ref.bib'), bibTarget);
      printOut({ ok: true, manifest, syncRes }, isJson(), () => {
        console.log(`已关联论文目录: ${resolved}`);
        console.log(`ref.bib 自动同步目标: ${bibTarget} (${syncRes.count} 篇)`);
        console.log(`已写入 VS Code 桥接清单: ${path.join(manifestDir, 'easy2paper.json')}`);
      });
    });
  });

program.parseAsync(process.argv).catch((err) => {
  if (isJson()) {
    process.stdout.write(JSON.stringify({ ok: false, error: (err as Error).message }) + '\n');
  } else {
    console.error('Error:', (err as Error).message);
  }
  process.exit(1);
});
