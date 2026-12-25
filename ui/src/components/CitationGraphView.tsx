import { useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Check, ExternalLink, Loader2, Plus } from 'lucide-react';
import { api } from '../api';
import type { CitationGraph, GraphNode } from '../types';

export function CitationGraphView({
  graph,
  loading,
  onFetchNode,
  onOpenLibraryPaper,
  onRefresh,
}: {
  graph: CitationGraph | null;
  loading: boolean;
  onFetchNode: (node: GraphNode) => Promise<void>;
  onOpenLibraryPaper: (paperId: string) => void;
  onRefresh: () => void;
}) {
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const [fetchingKey, setFetchingKey] = useState<string | null>(null);

  const layout = useMemo(() => {
    if (!graph) return null;
    const width = 460;
    const parents = graph.parents.slice(0, 8);
    const children = graph.children.slice(0, 8);
    const height = Math.max(260, Math.max(parents.length, children.length, 1) * 42 + 70);
    const cx = width / 2;
    const cy = height / 2;

    const place = (list: GraphNode[], x: number) =>
      list.map((n, i) => {
        const step = (height - 60) / Math.max(list.length, 1);
        return { node: n, x, y: 30 + step * i + step / 2 };
      });

    return {
      width,
      height,
      cx,
      cy,
      pPos: place(parents, 68),
      cPos: place(children, width - 68),
    };
  }, [graph]);

  const handleFetch = async (node: GraphNode) => {
    setFetchingKey(node.key);
    try {
      await onFetchNode(node);
    } finally {
      setFetchingKey(null);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
        <span>正在展开父引用与子被引链网...</span>
      </div>
    );
  }

  if (!graph) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-10 text-center text-xs text-slate-500">
        <span>点击下方按钮拉取该文献的引用与被引网络</span>
        <button
          onClick={onRefresh}
          className="badge-nowrap rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
        >
          加载父子引文链
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between text-[11px] text-slate-500">
        <span>数据源: {graph.source} · 父 {graph.parents.length} / 子 {graph.children.length}</span>
        <button onClick={onRefresh} className="badge-nowrap text-blue-600 hover:underline">
          刷新
        </button>
      </div>

      {layout && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
          <svg viewBox={`0 0 ${layout.width} ${layout.height}`} className="h-auto w-full">
            {layout.pPos.map(({ node, x, y }) => (
              <line
                key={`lp-${node.key}`}
                x1={x}
                y1={y}
                x2={layout.cx}
                y2={layout.cy}
                stroke="#94a3b8"
                strokeWidth="1.2"
                strokeOpacity="0.6"
              />
            ))}
            {layout.cPos.map(({ node, x, y }) => (
              <line
                key={`lc-${node.key}`}
                x1={layout.cx}
                y1={layout.cy}
                x2={x}
                y2={y}
                stroke="#3b82f6"
                strokeWidth="1.2"
                strokeOpacity="0.65"
              />
            ))}

            <g onClick={() => setSelected(graph.center)} className="cursor-pointer">
              <rect
                x={layout.cx - 48}
                y={layout.cy - 20}
                width={96}
                height={40}
                rx={8}
                fill="#1d4ed8"
              />
              <text
                x={layout.cx}
                y={layout.cy + 4}
                textAnchor="middle"
                fontSize="10"
                fontWeight="600"
                fill="#fff"
              >
                当前文献 ({graph.center.year || '?'})
              </text>
            </g>

            {layout.pPos.map(({ node, x, y }) => (
              <g key={`np-${node.key}`} onClick={() => setSelected(node)} className="cursor-pointer">
                <rect
                  x={x - 56}
                  y={y - 13}
                  width={112}
                  height={26}
                  rx={6}
                  fill={selected?.key === node.key ? '#0f172a' : node.in_library ? '#ecfdf5' : '#ffffff'}
                  stroke={node.in_library ? '#10b981' : '#cbd5e1'}
                  strokeWidth="1.2"
                />
                <text
                  x={x}
                  y={y + 4}
                  textAnchor="middle"
                  fontSize="9"
                  fill={selected?.key === node.key ? '#fff' : '#334155'}
                >
                  {(node.year || '?')} {node.title.slice(0, 12)}
                </text>
              </g>
            ))}

            {layout.cPos.map(({ node, x, y }) => (
              <g key={`nc-${node.key}`} onClick={() => setSelected(node)} className="cursor-pointer">
                <rect
                  x={x - 56}
                  y={y - 13}
                  width={112}
                  height={26}
                  rx={6}
                  fill={selected?.key === node.key ? '#0f172a' : node.in_library ? '#ecfdf5' : '#eff6ff'}
                  stroke={node.in_library ? '#10b981' : '#93c5fd'}
                  strokeWidth="1.2"
                />
                <text
                  x={x}
                  y={y + 4}
                  textAnchor="middle"
                  fontSize="9"
                  fill={selected?.key === node.key ? '#fff' : '#1e3a8a'}
                >
                  {(node.year || '?')} {node.title.slice(0, 12)}
                </text>
              </g>
            ))}
          </svg>
        </div>
      )}

      {selected && selected.relation !== 'center' && (
        <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-2.5 text-xs dark:border-blue-800 dark:bg-blue-950/30">
          <div className="font-medium leading-snug text-slate-900 dark:text-slate-100">{selected.title}</div>
          <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
            {[selected.year, selected.journal, selected.impact_factor ? `IF ${selected.impact_factor}` : '']
              .filter(Boolean)
              .join(' · ')}
          </div>
          <div className="mt-2 flex items-center gap-2">
            {selected.in_library && selected.library_paper_id ? (
              <button
                onClick={() => onOpenLibraryPaper(selected.library_paper_id!)}
                className="badge-nowrap inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] text-white"
              >
                <Check className="h-3 w-3" /> 打开文库内副本
              </button>
            ) : (
              <button
                onClick={() => handleFetch(selected)}
                disabled={fetchingKey === selected.key}
                className="badge-nowrap inline-flex items-center gap-1 rounded bg-blue-600 px-2 py-1 text-[11px] text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {fetchingKey === selected.key ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
                获取入库
              </button>
            )}
            {selected.url && (
              <button
                type="button"
                onClick={() => api.openExternal(selected.url).catch(() => window.open(selected.url, '_blank'))}
                className="badge-nowrap inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] text-slate-700 hover:bg-white dark:border-slate-600 dark:text-slate-200"
              >
                <ExternalLink className="h-3 w-3" /> 原网页
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-3">
        <div>
          <div className="mb-1.5 flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            <ArrowUpRight className="h-3.5 w-3.5" /> 父文献 / References（它引用了谁 · {graph.parents.length}）
          </div>
          <div className="flex flex-col gap-1.5">
            {graph.parents.length === 0 && <div className="text-[11px] text-slate-400">暂无索引记录</div>}
            {graph.parents.map((n) => (
              <NodeRow key={n.key} node={n} fetching={fetchingKey === n.key} onFetch={() => handleFetch(n)} onOpen={onOpenLibraryPaper} />
            ))}
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex items-center gap-1 text-[11px] font-semibold text-blue-700 dark:text-blue-400">
            <ArrowDownRight className="h-3.5 w-3.5" /> 子文献 / Cited By（谁引用了它 · {graph.children.length}）
          </div>
          <div className="flex flex-col gap-1.5">
            {graph.children.length === 0 && <div className="text-[11px] text-slate-400">暂无索引记录</div>}
            {graph.children.map((n) => (
              <NodeRow key={n.key} node={n} fetching={fetchingKey === n.key} onFetch={() => handleFetch(n)} onOpen={onOpenLibraryPaper} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function NodeRow({
  node,
  fetching,
  onFetch,
  onOpen,
}: {
  node: GraphNode;
  fetching: boolean;
  onFetch: () => void;
  onOpen: (id: string) => void;
}) {
  return (
    <div className="rounded-md border border-slate-200 bg-white p-2 text-[11px] dark:border-slate-700 dark:bg-slate-800/60">
      <div className="line-clamp-2 font-medium text-slate-800 dark:text-slate-100">{node.title}</div>
      <div className="mt-1 flex items-center justify-between gap-2 text-slate-500">
        <span className="truncate">
          {node.year || '?'} · {node.journal || '未知期刊'}
          {node.cited_by_count != null ? ` · 被引 ${node.cited_by_count}` : ''}
        </span>
        {node.in_library && node.library_paper_id ? (
          <button
            onClick={() => onOpen(node.library_paper_id!)}
            className="badge-nowrap text-[10px] font-medium text-emerald-600 hover:underline"
          >
            已入库
          </button>
        ) : (
          <button
            onClick={onFetch}
            disabled={fetching}
            className="badge-nowrap inline-flex items-center gap-0.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-blue-100 hover:text-blue-700 dark:bg-slate-700 dark:text-slate-200"
          >
            {fetching ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <Plus className="h-2.5 w-2.5" />}
            入库
          </button>
        )}
      </div>
    </div>
  );
}
