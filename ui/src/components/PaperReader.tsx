import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ArrowLeft,
  Check,
  Copy,
  Crop,
  Download,
  ExternalLink,
  GitBranch,
  Highlighter,
  Image as ImageIcon,
  Languages,
  Link2,
  Loader2,
  MessageSquarePlus,
  MousePointer2,
  Paperclip,
  PenLine,
  Quote,
  ShieldCheck,
  Sparkles,
  Star,
  StickyNote,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api } from '../api';
import type { AnnotationItem, CitationGraph, GraphNode, PaperRecord, SnippetItem } from '../types';
import { CitationGraphView } from './CitationGraphView';
import { RankBadges } from './RankBadges';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type ToolMode = 'select' | 'highlight' | 'ink' | 'note' | 'image' | 'link' | 'crop';
type DrawerTab = 'translate' | 'cite' | 'graph' | 'notes';

const COLORS = ['#fde047', '#86efac', '#93c5fd', '#fda4af', '#d8b4fe'];

export function PaperReader({
  paper,
  onBack,
  onOpenPaper,
  onReload,
  notify,
}: {
  paper: PaperRecord;
  onBack: () => void;
  onOpenPaper: (p: PaperRecord) => void;
  onReload: () => void;
  notify: (msg: string, action?: { label: string; onClick: () => void }) => void;
}) {
  const [scale, setScale] = useState(1.25);
  const [tool, setTool] = useState<ToolMode>('select');
  const [color, setColor] = useState(COLORS[0]);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('translate');

  const [annotations, setAnnotations] = useState<AnnotationItem[]>([]);
  const [snippets, setSnippets] = useState<SnippetItem[]>([]);
  const [citations, setCitations] = useState<Record<string, string>>({});
  const [graph, setGraph] = useState<CitationGraph | null>(null);
  const [graphLoading, setGraphLoading] = useState(false);

  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [textContent, setTextContent] = useState('');
  const [bilingualUrl, setBilingualUrl] = useState<string | null>(null);
  const [showBilingual, setShowBilingual] = useState(false);

  const [sourceText, setSourceText] = useState('');
  const [translatedText, setTranslatedText] = useState('');
  const [translateProvider, setTranslateProvider] = useState('');
  const [translating, setTranslating] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [bilingualLoading, setBilingualLoading] = useState(false);
  const [copiedStyle, setCopiedStyle] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [imgStickerFile, setImgStickerFile] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);

  const imgInputRef = useRef<HTMLInputElement>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const activeFileUrl = showBilingual && bilingualUrl ? bilingualUrl : `/api/papers/${paper.id}/file`;

  // Load sidecar data
  useEffect(() => {
    setGraph(null);
    setBilingualUrl(null);
    setShowBilingual(false);
    setTranslatedText('');
    setSourceText('');
    setCurrentPage(1);
    api.listAnnotations(paper.id).then((r) => setAnnotations(r.items)).catch(() => {});
    api.listSnippets(paper.id).then((r) => setSnippets(r.items)).catch(() => {});
    api.getCitations(paper.id).then((r) => setCitations(r.formats)).catch(() => {});

    if (paper.file_type === 'md' || paper.file_type === 'txt') {
      fetch(`/api/papers/${paper.id}/file`)
        .then((r) => r.text())
        .then(setTextContent)
        .catch(() => setTextContent('无法加载文本内容'));
    }
  }, [paper.id, paper.file_type]);

  // Load PDF document via PDF.js
  useEffect(() => {
    if (paper.file_type !== 'pdf' || !paper.file_rel) {
      setPdfDoc(null);
      setNumPages(0);
      return;
    }
    let cancelled = false;
    const task = pdfjsLib.getDocument(activeFileUrl);
    task.promise
      .then((doc) => {
        if (!cancelled) {
          setPdfDoc(doc);
          setNumPages(doc.numPages);
        }
      })
      .catch(() => {
        if (!cancelled) notify('PDF 加载失败，请确认文件存在');
      });
    return () => {
      cancelled = true;
      task.destroy().catch(() => {});
    };
  }, [paper.id, paper.file_type, paper.file_rel, activeFileUrl, notify]);

  const handleUndoLast = async () => {
    if (annotations.length === 0) return;
    const last = annotations[annotations.length - 1];
    try {
      await api.deleteAnnotation(paper.id, last.id);
      setAnnotations((prev) => prev.filter((x) => x.id !== last.id));
      notify(`已撤销第 ${last.page} 页的最近一条标注`);
    } catch (err) {
      notify(`撤销失败: ${(err as Error).message}`);
    }
  };

  // Reader keyboard shortcuts: Esc -> select mode, Ctrl+Z -> undo last annotation
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (e.key === 'Escape' && tool !== 'select') {
        setTool('select');
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && annotations.length > 0) {
        e.preventDefault();
        handleUndoLast();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, annotations]);

  // Ctrl + Wheel smooth zoom inside reader viewport
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setScale((s) => {
      const delta = e.deltaY < 0 ? 0.12 : -0.12;
      return Math.max(0.6, Math.min(2.6, +(s + delta).toFixed(2)));
    });
  };

  // Track visible current page on scroll
  const handleScroll = () => {
    const container = scrollContainerRef.current;
    if (!container || numPages === 0) return;
    const midY = container.getBoundingClientRect().top + container.clientHeight * 0.3;
    let bestPage = 1;
    let bestDist = Infinity;
    pageRefs.current.forEach((el, pNum) => {
      const r = el.getBoundingClientRect();
      const dist = Math.abs(r.top - midY);
      if (r.top <= midY && r.bottom >= midY) {
        bestPage = pNum;
        bestDist = -1;
      } else if (bestDist >= 0 && dist < bestDist) {
        bestDist = dist;
        bestPage = pNum;
      }
    });
    setCurrentPage(bestPage);
  };

  const jumpToPage = (pageNum: number) => {
    const clamped = Math.max(1, Math.min(numPages || 1, pageNum));
    const el = pageRefs.current.get(clamped);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setCurrentPage(clamped);
    }
  };

  const handleTranslate = async (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setSourceText(clean);
    setDrawerTab('translate');
    setTranslating(true);
    try {
      const res = await api.translate(clean);
      setTranslatedText(res.translated);
      setTranslateProvider(res.provider);
    } catch (err) {
      notify(`翻译失败: ${(err as Error).message}`);
    } finally {
      setTranslating(false);
    }
  };

  const handleTriggerBilingual = async () => {
    setBilingualLoading(true);
    try {
      const res = await api.triggerBilingual(paper.id);
      if (res.available && res.fileUrl) {
        setBilingualUrl(res.fileUrl);
        setShowBilingual(true);
        notify(res.message);
      } else {
        notify(`${res.message}${res.installHint ? `（${res.installHint}）` : ''}`);
      }
    } catch (err) {
      notify(`双语对照失败: ${(err as Error).message}`);
    } finally {
      setBilingualLoading(false);
    }
  };

  const handleLoadGraph = async () => {
    setGraphLoading(true);
    try {
      const g = await api.getGraph(paper.id, 14);
      setGraph(g);
    } catch (err) {
      notify(`引文链获取失败: ${(err as Error).message}`);
    } finally {
      setGraphLoading(false);
    }
  };

  const handleFetchGraphNode = async (node: GraphNode) => {
    const input = node.doi || node.openalex_id || node.url || node.title;
    const out = await api.fetchPaper(input, paper.folder_rel, {
      title: node.title,
      authors: node.authors,
      year: node.year,
      journal: node.journal,
      doi: node.doi,
      openalex_id: node.openalex_id,
      url: node.url,
      pdf_url: node.pdf_url,
    });
    notify(out.message);
    onReload();
    handleLoadGraph();
  };

  const handleExportPdf = async () => {
    setExporting(true);
    try {
      const res = await api.exportAnnotatedPdf(paper.id);
      // Download cleanly via hidden anchor (no blank popup in WebView2!)
      const a = document.createElement('a');
      a.href = `/api/exports/${encodeURIComponent(res.filename)}`;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      notify(`已生成带痕迹副本: ${res.filename}（原件分毫未动）`, {
        label: '在目录中定位',
        onClick: () => api.revealExport(res.filename),
      });
    } catch (err) {
      notify(`导出失败: ${(err as Error).message}`);
    } finally {
      setExporting(false);
    }
  };

  const handleAttachFile = async (file: File | undefined) => {
    if (!file) return;
    setAttaching(true);
    try {
      const res = await api.attachFile(paper.id, file);
      notify('已附加本地全文文件并备份只读原件');
      onReload();
      onOpenPaper(res.paper);
    } catch (err) {
      notify(`附加失败: ${(err as Error).message}`);
    } finally {
      setAttaching(false);
    }
  };

  const addAnn = async (page: number, kind: AnnotationItem['kind'], payload: Record<string, unknown>, c = color) => {
    try {
      const res = await api.addAnnotation(paper.id, { page, kind, color: c, payload });
      setAnnotations((prev) => [...prev, res.item]);
    } catch (err) {
      notify(`保存标注失败: ${(err as Error).message}`);
    }
  };

  const handleCropCaptured = async (page: number, dataUrl: string) => {
    try {
      const res = await api.addSnippet(paper.id, { page, imageBase64: dataUrl, note: `第 ${page} 页截图片段` });
      setSnippets((prev) => [res.item, ...prev]);
      notify(`已保存第 ${page} 页截图片段，正在尝试离线 OCR 翻译...`);
      setDrawerTab('translate');
      setOcrLoading(true);
      const ocr = await api.ocrTranslate(dataUrl);
      setSourceText(ocr.ocrText || '(未识别到文字)');
      setTranslatedText(ocr.translated || '');
      setTranslateProvider(ocr.provider || 'winrt-ocr');
    } catch (err) {
      notify(`截图保存完成，OCR 提示: ${(err as Error).message}`);
    } finally {
      setOcrLoading(false);
    }
  };

  const copyCite = (style: string, text: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedStyle(style);
    setTimeout(() => setCopiedStyle(null), 1500);
  };

  const openUrlSafe = (url: string) => {
    if (!url) return;
    api.openExternal(url).catch(() => window.open(url, '_blank'));
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-slate-100 dark:bg-slate-950">
      {/* Reader Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex min-w-0 items-center gap-2">
          <button
            onClick={onBack}
            className="badge-nowrap inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 返回文库
          </button>
          <div className="min-w-0">
            <div className="max-w-xs truncate text-xs font-semibold text-slate-900 lg:max-w-sm dark:text-slate-100">
              {paper.title}
            </div>
            <div className="flex items-center gap-2 text-[10px] text-slate-500">
              <button
                onClick={() => {
                  navigator.clipboard.writeText(`@${paper.cite_key}`);
                  notify(`已复制 @${paper.cite_key}`);
                }}
                className="font-mono hover:text-blue-600"
              >
                @{paper.cite_key}
              </button>
              <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400">
                <ShieldCheck className="h-3 w-3" /> 原件受保护
              </span>
            </div>
          </div>

          {/* Quick paper status & attach toggles */}
          <div className="hidden items-center gap-1 xl:flex">
            <button
              title={paper.starred ? '取消星标' : '加星标'}
              onClick={() => api.updatePaper(paper.id, { starred: !paper.starred }).then(onReload)}
              className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Star className={`h-3.5 w-3.5 ${paper.starred ? 'fill-amber-400 text-amber-400' : 'text-slate-400'}`} />
            </button>
            <button
              onClick={() => api.updatePaper(paper.id, { is_read: !paper.is_read }).then(onReload)}
              className={`badge-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${
                paper.is_read
                  ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  : 'bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300'
              }`}
            >
              {paper.is_read ? '已读' : '未读'}
            </button>
            {paper.journal && (
              <button
                title="刷新影响因子与分区"
                onClick={() =>
                  api.refreshRank(paper.id).then((r) => {
                    notify(r.found ? '已更新 IF / 分区' : '未查到新数据');
                    onReload();
                  })
                }
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800"
              >
                <Sparkles className="h-3.5 w-3.5" />
              </button>
            )}
            <input
              ref={attachInputRef}
              type="file"
              accept=".pdf,.html,.htm,.md,.txt,.png,.jpg,.jpeg,.webp"
              className="hidden"
              onChange={(e) => {
                handleAttachFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              title={paper.file_rel ? '替换本地全文文件' : '附加本地下载的 PDF'}
              onClick={() => attachInputRef.current?.click()}
              disabled={attaching}
              className="badge-nowrap inline-flex items-center gap-1 rounded border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
            >
              {attaching ? <Loader2 className="h-3 w-3 animate-spin" /> : <Paperclip className="h-3 w-3" />}
              {paper.file_rel ? '替换文件' : '附加PDF'}
            </button>
            {paper.url && (
              <button
                title="在默认浏览器中打开原网页"
                onClick={() => openUrlSafe(paper.url)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-blue-600 dark:hover:bg-slate-800"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Annotation Tool Modes */}
        {paper.file_type === 'pdf' && paper.file_rel && (
          <div className="flex flex-wrap items-center gap-1">
            {([
              ['select', MousePointer2, '划词'],
              ['highlight', Highlighter, '高光'],
              ['ink', PenLine, '画笔'],
              ['note', StickyNote, '批注'],
              ['image', ImageIcon, '贴图'],
              ['link', Link2, '链接'],
              ['crop', Crop, '截图/OCR'],
            ] as const).map(([mode, Icon, label]) => (
              <button
                key={mode}
                onClick={() => {
                  setTool(mode);
                  if (mode === 'image') imgInputRef.current?.click();
                }}
                className={`badge-nowrap inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition ${
                  tool === mode
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="h-3.5 w-3.5" /> {label}
              </button>
            ))}
            <input
              ref={imgInputRef}
              type="file"
              accept="image/png,image/jpeg"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                  setImgStickerFile(String(reader.result));
                  notify('已加载贴图，点击 PDF 页面任意位置放置');
                };
                reader.readAsDataURL(file);
                e.target.value = '';
              }}
            />

            <div className="mx-1 flex items-center gap-1">
              {COLORS.map((c) => (
                <button
                  key={c}
                  onClick={() => setColor(c)}
                  style={{ backgroundColor: c }}
                  className={`h-4 w-4 rounded-full border ${
                    color === c ? 'scale-110 border-slate-900 ring-1 ring-slate-900 dark:border-white dark:ring-white' : 'border-slate-300'
                  }`}
                />
              ))}
            </div>

            {annotations.length > 0 && (
              <button
                title="撤销上一条标注 (Ctrl+Z)"
                onClick={handleUndoLast}
                className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Undo2 className="h-3.5 w-3.5" />
              </button>
            )}

            <div className="mx-1 h-4 w-px bg-slate-200 dark:bg-slate-700" />
            {numPages > 0 && (
              <div className="mr-1 flex items-center gap-1 text-[11px] text-slate-500">
                <input
                  type="number"
                  min={1}
                  max={numPages}
                  value={currentPage}
                  onChange={(e) => jumpToPage(Number(e.target.value))}
                  className="w-10 rounded border border-slate-200 bg-slate-50 px-1 py-0.5 text-center text-[11px] dark:border-slate-700 dark:bg-slate-800"
                />
                <span>/ {numPages}</span>
              </div>
            )}

            <button onClick={() => setScale((s) => Math.max(0.6, +(s - 0.15).toFixed(2)))} className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800">
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="w-10 text-center text-[11px] text-slate-600 dark:text-slate-300">{Math.round(scale * 100)}%</span>
            <button onClick={() => setScale((s) => Math.min(2.6, +(s + 0.15).toFixed(2)))} className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800">
              <ZoomIn className="h-3.5 w-3.5" />
            </button>

            <button
              onClick={handleExportPdf}
              disabled={exporting}
              className="badge-nowrap ml-1 inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-600 dark:hover:bg-slate-800"
            >
              {exporting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
              导出带痕迹PDF
            </button>
          </div>
        )}
      </div>

      {/* Main Split: Reader Canvas + Right Research Drawer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Document Viewport */}
        <div
          ref={scrollContainerRef}
          onWheel={handleWheel}
          onScroll={handleScroll}
          className="flex-1 overflow-auto p-5"
        >
          {paper.file_type === 'pdf' && paper.file_rel ? (
            <div className="mx-auto flex flex-col items-center gap-5">
              {pdfDoc ? (
                Array.from({ length: numPages }, (_, idx) => (
                  <div
                    key={`${paper.id}-${idx + 1}-${showBilingual ? 'bi' : 'orig'}`}
                    ref={(el) => {
                      if (el) pageRefs.current.set(idx + 1, el);
                      else pageRefs.current.delete(idx + 1);
                    }}
                  >
                    <PdfPageView
                      pdfDoc={pdfDoc}
                      pageNumber={idx + 1}
                      scale={scale}
                      tool={tool}
                      color={color}
                      annotations={annotations.filter((a) => a.page === idx + 1)}
                      onAddAnnotation={(kind, payload) => addAnn(idx + 1, kind, payload)}
                      onCropCaptured={(dataUrl) => handleCropCaptured(idx + 1, dataUrl)}
                      imgStickerFile={imgStickerFile}
                      onStickerPlaced={() => setImgStickerFile(null)}
                      onQuickTranslate={handleTranslate}
                      onOpenExternal={openUrlSafe}
                      onQuickSnippet={(txt) => {
                        api.addSnippet(paper.id, { page: idx + 1, textContent: txt }).then((r) => {
                          setSnippets((prev) => [r.item, ...prev]);
                          notify('已保存文字摘录片段');
                        });
                      }}
                    />
                  </div>
                ))
              ) : (
                <div className="flex items-center gap-2 py-20 text-sm text-slate-500">
                  <Loader2 className="h-5 w-5 animate-spin text-blue-600" /> 正在渲染 PDF...
                </div>
              )}
            </div>
          ) : paper.file_type === 'html' && paper.file_rel ? (
            <iframe
              title={paper.title}
              src={`/api/papers/${paper.id}/file`}
              sandbox="allow-same-origin"
              className="mx-auto h-full min-h-[700px] w-full max-w-4xl rounded-xl border border-slate-200 bg-white shadow-sm"
            />
          ) : paper.file_type === 'image' && paper.file_rel ? (
            <div className="flex justify-center">
              <img
                src={`/api/papers/${paper.id}/file`}
                alt={paper.title}
                className="max-w-full rounded-xl border border-slate-200 bg-white shadow-sm"
              />
            </div>
          ) : (paper.file_type === 'md' || paper.file_type === 'txt') && paper.file_rel ? (
            <pre className="mx-auto max-w-4xl whitespace-pre-wrap rounded-xl border border-slate-200 bg-white p-6 text-sm leading-relaxed text-slate-800 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
              {textContent}
            </pre>
          ) : (
            <div className="mx-auto max-w-2xl rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <RankBadges
                impactFactor={paper.impact_factor}
                jcrQuartile={paper.jcr_quartile}
                casDivision={paper.cas_division}
                casTop={paper.cas_top}
                chineseCore={paper.chinese_core}
                accessTier={paper.access_tier}
                hasFile={Boolean(paper.file_rel)}
              />
              <h1 className="mt-3 text-lg font-bold text-slate-900 dark:text-slate-100">{paper.title}</h1>
              <div className="mt-1 text-xs text-slate-500">
                {paper.authors.join(', ')} · {paper.journal} · {paper.year}
              </div>
              {paper.abstract && <p className="mt-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">{paper.abstract}</p>}
              {paper.access_tier === 'free_oa' && paper.pdf_url && (
                <div className="mt-4 rounded-lg border border-cyan-200 bg-cyan-50/70 p-3 text-xs text-cyan-900 dark:border-cyan-800 dark:bg-cyan-950/40 dark:text-cyan-200">
                  已找到免费开放 PDF（出版商启用了浏览器验证，脚本无法直下）。点击下方「内置浏览器捕获下载」，在弹出的窗口中下载完成后将自动入库并直接打开阅读。
                </div>
              )}
              <div className="mt-5 flex flex-wrap items-center gap-2.5">
                {paper.pdf_url && (
                  <button
                    onClick={() => {
                      const launched = api.openInAppCapture(paper.id, paper.pdf_url, paper.title);
                      if (launched) {
                        notify('已打开内置捕获浏览器，下载完成后将自动入库并刷新本页');
                      } else {
                        openUrlSafe(paper.pdf_url);
                        notify('已在系统浏览器打开 PDF（下载后可点「附加 PDF」或拖入软件）');
                      }
                    }}
                    className="badge-nowrap inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700"
                  >
                    <Download className="h-3.5 w-3.5" /> 内置浏览器捕获下载 PDF
                  </button>
                )}
                {paper.url && (
                  <button
                    onClick={() => openUrlSafe(paper.url)}
                    className="badge-nowrap inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> 打开原文网页
                  </button>
                )}
                <button
                  onClick={() => attachInputRef.current?.click()}
                  disabled={attaching}
                  className="badge-nowrap inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {attaching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Paperclip className="h-3.5 w-3.5" />}
                  手动附加已下载的 PDF
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right Research Assistant Drawer */}
        <aside className="flex w-80 shrink-0 flex-col border-l border-slate-200 bg-white xl:w-96 dark:border-slate-800 dark:bg-slate-900">
          <div className="grid grid-cols-4 border-b border-slate-200 text-xs dark:border-slate-800">
            {([
              ['translate', Languages, '翻译'],
              ['cite', Quote, '引用'],
              ['graph', GitBranch, '引文链'],
              ['notes', MessageSquarePlus, `痕迹(${annotations.length + snippets.length})`],
            ] as const).map(([tab, Icon, label]) => (
              <button
                key={tab}
                onClick={() => {
                  setDrawerTab(tab);
                  if (tab === 'graph' && !graph && !graphLoading) handleLoadGraph();
                }}
                className={`badge-nowrap flex items-center justify-center gap-1 border-b-2 py-2.5 text-[11px] font-medium transition ${
                  drawerTab === tab
                    ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" /> {label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 text-xs">
            {drawerTab === 'translate' && (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">划词 / 截图 OCR 翻译</span>
                  {paper.file_type === 'pdf' && paper.file_rel && (
                    <button
                      onClick={handleTriggerBilingual}
                      disabled={bilingualLoading}
                      className="badge-nowrap inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[10px] font-medium text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
                    >
                      {bilingualLoading && <Loader2 className="h-3 w-3 animate-spin" />}
                      {bilingualUrl ? (showBilingual ? '切回原文' : '切至双语') : '整页对照(PDF2zh)'}
                    </button>
                  )}
                </div>

                <textarea
                  rows={4}
                  value={sourceText}
                  onChange={(e) => setSourceText(e.target.value)}
                  placeholder="在左侧 PDF 中划选文字，或使用顶部「截图/OCR」框选公式图表，也可直接粘贴英文段落..."
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs leading-relaxed outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-800"
                />

                <button
                  onClick={() => handleTranslate(sourceText)}
                  disabled={translating || !sourceText.trim()}
                  className="badge-nowrap inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {translating || ocrLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Languages className="h-3.5 w-3.5" />}
                  {ocrLoading ? '正在离线 OCR 识别...' : '翻译为中文'}
                </button>

                {translatedText && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3 dark:border-emerald-800 dark:bg-emerald-950/30">
                    <div className="mb-1 flex items-center justify-between text-[10px] text-emerald-700 dark:text-emerald-400">
                      <span>译文 ({translateProvider})</span>
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(translatedText);
                          notify('已复制译文');
                        }}
                        className="hover:underline"
                      >
                        复制
                      </button>
                    </div>
                    <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-800 dark:text-slate-100">
                      {translatedText}
                    </p>
                  </div>
                )}
              </div>
            )}

            {drawerTab === 'cite' && (
              <div className="flex flex-col gap-3">
                {([
                  ['typst', '温医大 Typst 引用键'],
                  ['gbt7714', '国标 GB/T 7714-2015'],
                  ['bibtex', 'BibTeX（兼容双语 ref.bib）'],
                  ['apa', 'APA'],
                  ['ama', 'AMA（医学期刊）'],
                ] as const).map(([style, label]) => (
                  <div key={style} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-700 dark:bg-slate-800/50">
                    <div className="mb-1 flex items-center justify-between">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">{label}</span>
                      <button
                        onClick={() => copyCite(style, citations[style] || '')}
                        className="badge-nowrap inline-flex items-center gap-0.5 text-[10px] text-blue-600 hover:underline dark:text-blue-400"
                      >
                        {copiedStyle === style ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {copiedStyle === style ? '已复制' : '复制'}
                      </button>
                    </div>
                    <pre className="whitespace-pre-wrap break-all font-mono text-[10.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                      {citations[style] || ''}
                    </pre>
                  </div>
                ))}
                <button
                  onClick={() => api.syncBib().then((r) => notify(`已同步 ${r.count} 篇至 ref.bib`)).catch((e) => notify(e.message))}
                  className="rounded-lg bg-emerald-600 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                >
                  一键同步全部至论文 ref.bib
                </button>
              </div>
            )}

            {drawerTab === 'graph' && (
              <CitationGraphView
                graph={graph}
                loading={graphLoading}
                onFetchNode={handleFetchGraphNode}
                onOpenLibraryPaper={(id) => {
                  api.getPaper(id).then((r) => onOpenPaper(r.paper));
                }}
                onRefresh={handleLoadGraph}
              />
            )}

            {drawerTab === 'notes' && (
              <div className="flex flex-col gap-3">
                <div className="font-semibold text-slate-700 dark:text-slate-200">批注痕迹（{annotations.length} · 点击跳转页码）</div>
                {annotations.map((a) => (
                  <div
                    key={a.id}
                    onClick={() => jumpToPage(a.page)}
                    className="flex cursor-pointer items-start justify-between gap-2 rounded-lg border border-slate-200 p-2 transition hover:border-blue-300 dark:border-slate-700 dark:hover:border-blue-700"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-[10px] text-slate-500">
                        <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: a.color }} />
                        <span>第 {a.page} 页 · {a.kind}</span>
                      </div>
                      {Boolean(a.payload.text) && <div className="mt-1 text-[11px] text-slate-800 dark:text-slate-100">{String(a.payload.text)}</div>}
                      {Boolean(a.payload.url) && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            openUrlSafe(String(a.payload.url));
                          }}
                          className="mt-1 block max-w-full truncate text-left text-[11px] text-blue-600 underline dark:text-blue-400"
                        >
                          {String(a.payload.url)}
                        </button>
                      )}
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        api.deleteAnnotation(paper.id, a.id).then(() =>
                          setAnnotations((prev) => prev.filter((x) => x.id !== a.id))
                        );
                      }}
                      className="text-slate-400 hover:text-rose-500"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}

                <div className="mt-2 font-semibold text-slate-700 dark:text-slate-200">截取片段 / 摘录（{snippets.length}）</div>
                {snippets.map((s) => (
                  <div
                    key={s.id}
                    onClick={() => s.page && jumpToPage(s.page)}
                    className="cursor-pointer rounded-lg border border-slate-200 p-2 transition hover:border-blue-300 dark:border-slate-700 dark:hover:border-blue-700"
                  >
                    <div className="mb-1 flex items-center justify-between text-[10px] text-slate-500">
                      <span>第 {s.page ?? '?'} 页 · {s.kind === 'image' ? '截图' : '摘录'}</span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          api.deleteSnippet(paper.id, s.id).then(() =>
                            setSnippets((prev) => prev.filter((x) => x.id !== s.id))
                          );
                        }}
                        className="text-slate-400 hover:text-rose-500"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {s.image_rel && (
                      <img src={`/api/snippets/file/${s.image_rel}`} alt="snippet" className="mb-1.5 max-h-40 rounded border border-slate-200" />
                    )}
                    {s.text_content && <p className="text-[11px] leading-relaxed text-slate-700 dark:text-slate-200">{s.text_content}</p>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

function PdfPageView({
  pdfDoc,
  pageNumber,
  scale,
  tool,
  color,
  annotations,
  onAddAnnotation,
  onCropCaptured,
  imgStickerFile,
  onStickerPlaced,
  onQuickTranslate,
  onOpenExternal,
  onQuickSnippet,
}: {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  tool: ToolMode;
  color: string;
  annotations: AnnotationItem[];
  onAddAnnotation: (kind: AnnotationItem['kind'], payload: Record<string, unknown>) => void;
  onCropCaptured: (dataUrl: string) => void;
  imgStickerFile: string | null;
  onStickerPlaced: () => void;
  onQuickTranslate: (text: string) => void;
  onOpenExternal: (url: string) => void;
  onQuickSnippet: (text: string) => void;
}) {
  const pageBoxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 600, h: 800 });

  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurr, setDragCurr] = useState<{ x: number; y: number } | null>(null);
  const [inkPoints, setInkPoints] = useState<Array<{ x: number; y: number }>>([]);
  const [selectionBar, setSelectionBar] = useState<{
    text: string;
    x: number;
    y: number;
    rects: Array<{ x: number; y: number; w: number; h: number }>;
  } | null>(null);
  const [inlinePrompt, setInlinePrompt] = useState<{
    kind: 'note' | 'link';
    x: number;
    y: number;
    value: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    pdfDoc.getPage(pageNumber).then(async (page) => {
      if (cancelled) return;
      const vp = page.getViewport({ scale });
      setSize({ w: vp.width, h: vp.height });
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = vp.width * dpr;
      canvas.height = vp.height * dpr;
      canvas.style.width = `${vp.width}px`;
      canvas.style.height = `${vp.height}px`;
      const ctx = canvas.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderTask = page.render({ canvasContext: ctx, viewport: vp });
      try {
        await renderTask.promise;
      } catch (err) {
        if ((err as { name?: string })?.name === 'RenderingCancelledException') return;
        throw err;
      }

      // Render selectable text spans
      const textDiv = textLayerRef.current;
      if (textDiv && !cancelled) {
        textDiv.innerHTML = '';
        const content = await page.getTextContent();
        for (const item of content.items) {
          if (!('str' in item) || !item.str) continue;
          const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
          const fontHeight = Math.hypot(tx[2], tx[3]);
          const span = document.createElement('span');
          span.textContent = item.str;
          span.style.left = `${tx[4]}px`;
          span.style.top = `${tx[5] - fontHeight}px`;
          span.style.fontSize = `${fontHeight}px`;
          textDiv.appendChild(span);
        }
      }
    }).catch(() => {});
    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // ignore cancel errors
      }
    };
  }, [pdfDoc, pageNumber, scale]);

  const toNorm = (e: React.MouseEvent) => {
    const rect = (overlayRef.current || canvasRef.current)?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handleOverlayMouseDown = (e: React.MouseEvent) => {
    if (tool === 'select') return;
    const pt = toNorm(e);
    if (tool === 'note') {
      setInlinePrompt({ kind: 'note', x: pt.x, y: pt.y, value: '' });
      return;
    }
    if (tool === 'link') {
      setInlinePrompt({ kind: 'link', x: pt.x, y: pt.y, value: 'https://' });
      return;
    }
    if (tool === 'image' && imgStickerFile) {
      onAddAnnotation('image', { x: pt.x, y: pt.y, w: 0.25, h: 0.16, dataUrl: imgStickerFile });
      onStickerPlaced();
      return;
    }
    if (tool === 'ink') {
      setInkPoints([pt]);
      return;
    }
    if (tool === 'highlight' || tool === 'crop') {
      setDragStart(pt);
      setDragCurr(pt);
    }
  };

  const handleOverlayMouseMove = (e: React.MouseEvent) => {
    if (tool === 'ink' && inkPoints.length > 0) {
      setInkPoints((prev) => [...prev, toNorm(e)]);
    } else if (dragStart) {
      setDragCurr(toNorm(e));
    }
  };

  const handleOverlayMouseUp = () => {
    if (tool === 'ink' && inkPoints.length > 1) {
      onAddAnnotation('ink', { points: inkPoints, strokeWidth: 2 });
      setInkPoints([]);
      return;
    }
    if (dragStart && dragCurr) {
      const x = Math.min(dragStart.x, dragCurr.x);
      const y = Math.min(dragStart.y, dragCurr.y);
      const w = Math.abs(dragCurr.x - dragStart.x);
      const h = Math.abs(dragCurr.y - dragStart.y);
      setDragStart(null);
      setDragCurr(null);
      if (w < 0.01 || h < 0.01) return;

      if (tool === 'highlight') {
        onAddAnnotation('highlight', { rects: [{ x, y, w, h }] });
      } else if (tool === 'crop' && canvasRef.current) {
        const src = canvasRef.current;
        const out = document.createElement('canvas');
        out.width = Math.max(10, Math.round(w * src.width));
        out.height = Math.max(10, Math.round(h * src.height));
        const ctx = out.getContext('2d')!;
        ctx.drawImage(
          src,
          x * src.width,
          y * src.height,
          w * src.width,
          h * src.height,
          0,
          0,
          out.width,
          out.height
        );
        onCropCaptured(out.toDataURL('image/png'));
      }
    }
  };

  const commitInlinePrompt = () => {
    if (!inlinePrompt) return;
    const val = inlinePrompt.value.trim();
    if (val && !(inlinePrompt.kind === 'link' && val === 'https://')) {
      if (inlinePrompt.kind === 'note') {
        onAddAnnotation('note', { x: inlinePrompt.x, y: inlinePrompt.y, text: val });
      } else {
        onAddAnnotation('link', { x: inlinePrompt.x, y: inlinePrompt.y, url: val, text: val });
      }
    }
    setInlinePrompt(null);
  };

  return (
    <div
      ref={pageBoxRef}
      className="relative bg-white shadow-md"
      style={{ width: size.w, height: size.h }}
      onMouseUp={() => {
        if (tool !== 'select') return;
        const sel = window.getSelection();
        const txt = sel?.toString().trim() || '';
        const box = pageBoxRef.current?.getBoundingClientRect();
        if (txt.length >= 2 && sel && sel.rangeCount > 0 && box) {
          const range = sel.getRangeAt(0);
          const br = range.getBoundingClientRect();
          const rects = Array.from(range.getClientRects())
            .filter((r) => r.width > 1 && r.height > 1)
            .map((r) => ({
              x: Math.max(0, Math.min(1, (r.left - box.left) / box.width)),
              y: Math.max(0, Math.min(1, (r.top - box.top) / box.height)),
              w: Math.max(0, Math.min(1, r.width / box.width)),
              h: Math.max(0, Math.min(1, r.height / box.height)),
            }));
          const popX = Math.max(110, Math.min(box.width - 110, br.left - box.left + br.width / 2));
          const popY = Math.max(8, br.top - box.top - 40);
          setSelectionBar({ text: txt, x: popX, y: popY, rects });
        } else {
          setSelectionBar(null);
        }
      }}
    >
      <canvas ref={canvasRef} className="block" />
      <div ref={textLayerRef} className="pdf-text-layer" style={{ pointerEvents: tool === 'select' ? 'auto' : 'none' }} />

      {/* Persistent vector annotations overlay */}
      <svg
        ref={overlayRef}
        viewBox={`0 0 ${size.w} ${size.h}`}
        className={`absolute inset-0 h-full w-full ${
          tool === 'select' ? 'pointer-events-none' : 'cursor-crosshair'
        }`}
        onMouseDown={handleOverlayMouseDown}
        onMouseMove={handleOverlayMouseMove}
        onMouseUp={handleOverlayMouseUp}
      >
        {annotations.map((ann) => {
          const p = ann.payload || {};
          if (ann.kind === 'highlight') {
            const rects = (p.rects as Array<{ x: number; y: number; w: number; h: number }>) || [];
            return rects.map((r, i) => (
              <rect
                key={`${ann.id}-${i}`}
                x={r.x * size.w}
                y={r.y * size.h}
                width={r.w * size.w}
                height={r.h * size.h}
                fill={ann.color}
                fillOpacity={0.34}
              />
            ));
          }
          if (ann.kind === 'ink') {
            const pts = (p.points as Array<{ x: number; y: number }>) || [];
            const d = pts.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x * size.w} ${pt.y * size.h}`).join(' ');
            return <path key={ann.id} d={d} fill="none" stroke={ann.color} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />;
          }
          if (ann.kind === 'note' || ann.kind === 'link') {
            const x = Number(p.x ?? 0.1) * size.w;
            const y = Number(p.y ?? 0.1) * size.h;
            const label = String(p.text || p.url || '');
            return (
              <g
                key={ann.id}
                className="pointer-events-auto cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  if (ann.kind === 'link' && p.url) onOpenExternal(String(p.url));
                }}
              >
                <title>{label}</title>
                <circle cx={x} cy={y} r={8} fill={ann.color} stroke="#334155" strokeWidth={1.2} />
                <text x={x + 12} y={y + 4} fontSize="11" fill={ann.kind === 'link' ? '#1d4ed8' : '#0f172a'}>
                  {label.slice(0, 26)}
                </text>
              </g>
            );
          }
          if (ann.kind === 'image' && typeof p.dataUrl === 'string') {
            return (
              <image
                key={ann.id}
                href={p.dataUrl}
                x={Number(p.x ?? 0.1) * size.w}
                y={Number(p.y ?? 0.1) * size.h}
                width={Number(p.w ?? 0.25) * size.w}
                height={Number(p.h ?? 0.16) * size.h}
              />
            );
          }
          return null;
        })}

        {inkPoints.length > 1 && (
          <path
            d={inkPoints.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x * size.w} ${pt.y * size.h}`).join(' ')}
            fill="none"
            stroke={color}
            strokeWidth={2.5}
            strokeLinecap="round"
          />
        )}
        {dragStart && dragCurr && (
          <rect
            x={Math.min(dragStart.x, dragCurr.x) * size.w}
            y={Math.min(dragStart.y, dragCurr.y) * size.h}
            width={Math.abs(dragCurr.x - dragStart.x) * size.w}
            height={Math.abs(dragCurr.y - dragStart.y) * size.h}
            fill={tool === 'crop' ? 'rgba(37,99,235,0.18)' : color}
            fillOpacity={0.35}
            stroke={tool === 'crop' ? '#2563eb' : 'none'}
            strokeWidth={1.5}
            strokeDasharray={tool === 'crop' ? '4 2' : undefined}
          />
        )}
      </svg>

      {/* Inline Note / Link Popover (NO window.prompt!) */}
      {inlinePrompt && (
        <div
          className="absolute z-30 flex w-64 flex-col gap-1.5 rounded-xl border border-slate-300 bg-white p-2.5 shadow-xl dark:border-slate-600 dark:bg-slate-800"
          style={{
            left: Math.max(8, Math.min(size.w - 264, inlinePrompt.x * size.w)),
            top: Math.max(8, Math.min(size.h - 110, inlinePrompt.y * size.h)),
          }}
        >
          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
            {inlinePrompt.kind === 'note' ? '添加批注便签' : '插入超链接标记'}
          </div>
          <input
            autoFocus
            value={inlinePrompt.value}
            onChange={(e) => setInlinePrompt({ ...inlinePrompt, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitInlinePrompt();
              if (e.key === 'Escape') setInlinePrompt(null);
            }}
            placeholder={inlinePrompt.kind === 'note' ? '输入批注内容...' : 'https://...'}
            className="rounded-lg border border-slate-300 px-2 py-1 text-xs outline-none focus:border-blue-500 dark:border-slate-600 dark:bg-slate-900"
          />
          <div className="flex justify-end gap-1.5 text-[11px]">
            <button onClick={() => setInlinePrompt(null)} className="rounded px-2 py-0.5 text-slate-500 hover:bg-slate-100">
              取消
            </button>
            <button onClick={commitInlinePrompt} className="rounded bg-blue-600 px-2.5 py-0.5 font-medium text-white hover:bg-blue-700">
              保存
            </button>
          </div>
        </div>
      )}

      {/* Smart floating text-selection bar positioned right over selection */}
      {selectionBar && (
        <div
          className="absolute z-20 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 shadow-lg dark:border-slate-700 dark:bg-slate-800"
          style={{ left: selectionBar.x, top: selectionBar.y }}
        >
          {selectionBar.rects.length > 0 && (
            <button
              onClick={() => {
                onAddAnnotation('highlight', { rects: selectionBar.rects, text: selectionBar.text.slice(0, 120) });
                window.getSelection()?.removeAllRanges();
                setSelectionBar(null);
              }}
              className="badge-nowrap rounded px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/50"
            >
              高亮
            </button>
          )}
          <button
            onClick={() => {
              onQuickTranslate(selectionBar.text);
              setSelectionBar(null);
            }}
            className="badge-nowrap rounded px-2 py-0.5 text-[11px] font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400"
          >
            翻译
          </button>
          <button
            onClick={() => {
              onQuickSnippet(selectionBar.text);
              setSelectionBar(null);
            }}
            className="badge-nowrap rounded px-2 py-0.5 text-[11px] text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            摘录
          </button>
          <button
            onClick={() => {
              navigator.clipboard.writeText(selectionBar.text);
              setSelectionBar(null);
            }}
            className="badge-nowrap rounded px-2 py-0.5 text-[11px] text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            复制
          </button>
        </div>
      )}

      <span className="pointer-events-none absolute bottom-1.5 right-2 rounded bg-slate-900/50 px-1.5 py-0.5 text-[10px] text-white">
        {pageNumber}
      </span>
    </div>
  );
}
