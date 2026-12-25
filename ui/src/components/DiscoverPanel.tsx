import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Link2,
  Loader2,
  Search,
} from 'lucide-react';
import { api } from '../api';
import type { FolderNode, PaperRecord, SearchResult } from '../types';
import { RankBadges } from './RankBadges';

const ALL_SOURCES = [
  { id: 'pubmed', label: 'PubMed / EuropePMC' },
  { id: 'openalex', label: 'OpenAlex' },
  { id: 's2', label: 'Semantic Scholar' },
  { id: 'arxiv', label: 'arXiv' },
];

export function DiscoverPanel({
  folders,
  defaultFolder,
  externalSearch,
  onImported,
  onOpenPaper,
  notify,
}: {
  folders: FolderNode[];
  defaultFolder: string;
  externalSearch?: { q: string; seq: number } | null;
  onImported: () => void;
  onOpenPaper: (paper: PaperRecord) => void;
  notify: (msg: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [fetchInput, setFetchInput] = useState('');
  const [sources, setSources] = useState<string[]>(['pubmed', 'openalex', 'arxiv']);
  const [oaOnly, setOaOnly] = useState(false);
  const [targetFolder, setTargetFolder] = useState(defaultFolder === '__ALL__' ? '' : defaultFolder);
  const [loading, setLoading] = useState(false);
  const [fetchingKey, setFetchingKey] = useState<string | null>(null);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const toggleSource = (id: string) => {
    setSources((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const runSearch = async (qText: string) => {
    const clean = qText.trim();
    if (!clean) return;
    setLoading(true);
    setErrors({});
    try {
      const out = await api.searchOnline(clean, sources.length ? sources : ['pubmed', 'openalex'], oaOnly, 12);
      setResults(out.results);
      setErrors(out.errors);
    } catch (err) {
      notify(`检索失败: ${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (defaultFolder !== '__ALL__') setTargetFolder(defaultFolder);
  }, [defaultFolder]);

  useEffect(() => {
    if (externalSearch?.q) {
      setQuery(externalSearch.q);
      runSearch(externalSearch.q);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalSearch?.seq]);

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    await runSearch(query);
  };

  const handleDirectFetch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!fetchInput.trim()) return;
    setFetchingKey('__direct__');
    try {
      const out = await api.fetchPaper(fetchInput.trim(), targetFolder);
      notify(out.message);
      setFetchInput('');
      onImported();
      if (out.paper) onOpenPaper(out.paper);
    } catch (err) {
      notify(`获取失败: ${(err as Error).message}`);
    } finally {
      setFetchingKey(null);
    }
  };

  const handleFetchResult = async (r: SearchResult) => {
    setFetchingKey(r.key);
    try {
      const input = r.doi || r.pmid || r.arxiv_id || r.url || r.title;
      const out = await api.fetchPaper(input, targetFolder, {
        title: r.title,
        authors: r.authors,
        year: r.year,
        journal: r.journal,
        doi: r.doi,
        pmid: r.pmid,
        pmcid: r.pmcid,
        arxiv_id: r.arxiv_id,
        openalex_id: r.openalex_id,
        url: r.url,
        pdf_url: r.pdf_url,
        abstract: r.abstract,
      });
      notify(out.message);
      setResults((prev) =>
        prev.map((x) => (x.key === r.key ? { ...x, in_library: true, library_paper_id: out.paper.id } : x))
      );
      onImported();
      if (out.needs_browser_capture && out.paper) {
        onOpenPaper(out.paper);
      }
    } catch (err) {
      notify(`入库失败: ${(err as Error).message}`);
    } finally {
      setFetchingKey(null);
    }
  };

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col gap-4 overflow-y-auto p-6">
      {/* Direct URL / DOI sniffer card */}
      <form
        onSubmit={handleDirectFetch}
        className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800/70"
      >
        <div className="mb-2 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
            <Link2 className="h-4 w-4 text-blue-600" />
            <span>链接 / DOI / PMID / arXiv 智能获取（免费优先，自动备份原件）</span>
          </div>
          <select
            value={targetFolder}
            onChange={(e) => setTargetFolder(e.target.value)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200"
          >
            <option value="">存至: 根目录</option>
            {folders.map((f) => (
              <option key={f.id} value={f.rel_path}>
                存至: {f.rel_path}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-2">
          <input
            type="text"
            value={fetchInput}
            onChange={(e) => setFetchInput(e.target.value)}
            placeholder="粘贴论文链接、DOI（如 10.4258/hir.2022.28.3.188）、PMID、PMCID 或 arXiv 编号..."
            className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-slate-600 dark:bg-slate-900"
          />
          <button
            type="submit"
            disabled={fetchingKey === '__direct__' || !fetchInput.trim()}
            className="badge-nowrap inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {fetchingKey === '__direct__' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            自动获取入库
          </button>
        </div>
      </form>

      {/* Multi-source free search */}
      <form
        onSubmit={handleSearch}
        className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800/70"
      >
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="跨源检索关键词（例：systemic immune-inflammation index cardiovascular）"
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-blue-500 dark:border-slate-600 dark:bg-slate-900"
            />
          </div>
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="badge-nowrap inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-blue-600 dark:hover:bg-blue-700"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            聚合检索
          </button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
          {ALL_SOURCES.map((s) => (
            <label key={s.id} className="badge-nowrap inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={sources.includes(s.id)}
                onChange={() => toggleSource(s.id)}
                className="rounded border-slate-300"
              />
              {s.label}
            </label>
          ))}
          <span className="h-3.5 w-px bg-slate-200 dark:bg-slate-700" />
          <label className="badge-nowrap inline-flex cursor-pointer items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
            <input
              type="checkbox"
              checked={oaOnly}
              onChange={(e) => setOaOnly(e.target.checked)}
              className="rounded border-slate-300"
            />
            仅显示免费开放全文 / 网页
          </label>
        </div>
        {Object.keys(errors).length > 0 && (
          <div className="mt-2 text-xs text-amber-600">
            部分源暂时限流或不可达: {Object.entries(errors).map(([k, v]) => `${k}(${v})`).join('；')}
          </div>
        )}
      </form>

      {/* Results list */}
      <div className="flex flex-col gap-2.5 pb-6">
        {results.length === 0 && !loading && (
          <div className="rounded-xl border border-dashed border-slate-300 py-14 text-center text-sm text-slate-500 dark:border-slate-700">
            输入关键词检索 PubMed / OpenAlex / Semantic Scholar / arXiv，或在上方直接粘贴 DOI / 链接抓全文
          </div>
        )}
        {results.map((r) => (
          <div
            key={r.key}
            className="rounded-xl border border-slate-200 bg-white p-4 transition hover:border-blue-300 dark:border-slate-700 dark:bg-slate-800/60"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold leading-snug text-slate-900 dark:text-slate-100">{r.title}</h3>
                <div className="mt-1 truncate text-xs text-slate-500 dark:text-slate-400">
                  {r.authors.slice(0, 5).join(', ')}
                  {r.authors.length > 5 ? ' et al.' : ''} · {r.journal || '未知期刊'} · {r.year || '?'}
                  {r.cited_by_count != null ? ` · 被引 ${r.cited_by_count}` : ''}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <RankBadges
                    impactFactor={r.rank?.impact_factor}
                    jcrQuartile={r.rank?.jcr_quartile}
                    casDivision={r.rank?.cas_division}
                    casTop={r.rank?.cas_top}
                    chineseCore={r.rank?.chinese_core}
                    accessTier={r.access_tier}
                  />
                  {r.sources.map((s) => (
                    <span
                      key={s}
                      className="badge-nowrap rounded bg-slate-100 px-1.5 py-0.5 text-[10px] uppercase text-slate-500 dark:bg-slate-700 dark:text-slate-300"
                    >
                      {s}
                    </span>
                  ))}
                </div>
                {r.abstract && (
                  <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    {r.abstract}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 flex-col gap-1.5">
                {r.in_library ? (
                  <span className="badge-nowrap inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" /> 已在文库
                  </span>
                ) : (
                  <button
                    onClick={() => handleFetchResult(r)}
                    disabled={fetchingKey === r.key}
                    className="badge-nowrap inline-flex items-center justify-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {fetchingKey === r.key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                    {r.access_tier === 'free_oa' ? '下载 PDF 入库' : r.access_tier === 'free_web' ? '抓取快照' : '收藏元数据'}
                  </button>
                )}
                {r.url && (
                  <button
                    type="button"
                    onClick={() => api.openExternal(r.url).catch(() => window.open(r.url, '_blank'))}
                    className="badge-nowrap inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> 网页打开
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
