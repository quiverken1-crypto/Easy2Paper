import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  Grid2x2,
  Image as ImageIcon,
  List,
  Pencil,
  RefreshCw,
  Scissors,
  Search,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../api';
import type { FolderNode, PaperRecord } from '../types';
import { RankBadges } from './RankBadges';

interface MarqueeBox {
  startX: number;
  startY: number;
  currX: number;
  currY: number;
}

export function LibraryExplorer({
  folders,
  papers,
  currentFolder,
  onSelectFolder,
  onOpenPaper,
  onReload,
  notify,
  onOpenSettings,
  totalCount,
  rootCount,
}: {
  folders: FolderNode[];
  papers: PaperRecord[];
  currentFolder: string;
  onSelectFolder: (rel: string) => void;
  onOpenPaper: (paper: PaperRecord) => void;
  onReload: () => void;
  notify: (msg: string) => void;
  onOpenSettings: () => void;
  totalCount: number;
  rootCount: number;
}) {
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [filterQ, setFilterQ] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'unread' | 'starred'>('all');
  const [q1Only, setQ1Only] = useState(false);
  const [minIf, setMinIf] = useState('');
  const [sortBy, setSortBy] = useState<'created_desc' | 'year_desc' | 'if_desc' | 'title_asc'>('created_desc');

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [clipboard, setClipboard] = useState<{ mode: 'copy' | 'cut'; ids: string[] } | null>(null);
  const [renamingPaperId, setRenamingPaperId] = useState<string | null>(null);
  const [renamePaperText, setRenamePaperText] = useState('');
  const [renamingFolderRel, setRenamingFolderRel] = useState<string | null>(null);
  const [renameFolderText, setRenameFolderText] = useState('');
  const [newFolderParent, setNewFolderParent] = useState<string | null>(null);
  const [newFolderName, setNewFolderName] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<MarqueeBox | null>(null);

  const areaRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());
  const fileInputRef = useRef<HTMLInputElement>(null);

  const filteredPapers = useMemo(() => {
    const q = filterQ.trim().toLowerCase();
    const minIfNum = minIf ? Number.parseFloat(minIf) : NaN;
    let list = papers.filter((p) => {
      if (currentFolder !== '__ALL__' && p.folder_rel !== currentFolder) return false;
      if (statusFilter === 'unread' && p.is_read) return false;
      if (statusFilter === 'starred' && !p.starred) return false;
      if (q1Only && p.jcr_quartile !== 'Q1' && p.cas_division !== '1区') return false;
      if (!Number.isNaN(minIfNum) && (p.impact_factor == null || p.impact_factor < minIfNum)) return false;
      if (q) {
        const hay = `${p.title} ${p.authors.join(' ')} ${p.journal} ${p.cite_key} ${p.doi} ${p.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    list = [...list];
    if (sortBy === 'year_desc') list.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
    else if (sortBy === 'if_desc') list.sort((a, b) => (b.impact_factor ?? -1) - (a.impact_factor ?? -1));
    else if (sortBy === 'title_asc') list.sort((a, b) => a.title.localeCompare(b.title));
    else list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return list;
  }, [papers, currentFolder, filterQ, statusFilter, q1Only, minIf, sortBy]);

  // Keyboard shortcuts matching standard OS file explorer logic
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if (e.key === 'F2' && selectedIds.size === 1) {
        e.preventDefault();
        const id = Array.from(selectedIds)[0];
        const p = papers.find((x) => x.id === id);
        if (p) {
          setRenamingPaperId(p.id);
          setRenamePaperText(p.title);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelectedIds(new Set(filteredPapers.map((p) => p.id)));
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedIds.size > 0) {
        e.preventDefault();
        setClipboard({ mode: 'copy', ids: Array.from(selectedIds) });
        notify(`已复制 ${selectedIds.size} 篇文献（Ctrl+V 粘贴到目标文件夹）`);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x' && selectedIds.size > 0) {
        e.preventDefault();
        setClipboard({ mode: 'cut', ids: Array.from(selectedIds) });
        notify(`已剪切 ${selectedIds.size} 篇文献（Ctrl+V 移动到目标文件夹）`);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && clipboard && clipboard.ids.length > 0) {
        e.preventDefault();
        const dst = currentFolder === '__ALL__' ? '' : currentFolder;
        const action = clipboard.mode === 'cut' ? api.movePapers(clipboard.ids, dst) : api.copyPapers(clipboard.ids, dst);
        action
          .then(() => {
            notify(
              clipboard.mode === 'cut'
                ? `已移动 ${clipboard.ids.length} 篇文献至 ${dst || '根目录'}`
                : `已粘贴复制 ${clipboard.ids.length} 篇文献至 ${dst || '根目录'}`
            );
            if (clipboard.mode === 'cut') setClipboard(null);
            onReload();
          })
          .catch((err) => notify(`操作失败: ${(err as Error).message}`));
      } else if (e.key === 'Delete' && selectedIds.size > 0) {
        e.preventDefault();
        if (confirm(`确定删除选中的 ${selectedIds.size} 篇文献及其本地工作文件吗？`)) {
          api
            .deletePapers(Array.from(selectedIds))
            .then(() => {
              notify(`已删除 ${selectedIds.size} 篇文献`);
              setSelectedIds(new Set());
              onReload();
            })
            .catch((err) => notify(`删除失败: ${(err as Error).message}`));
        }
      } else if (e.key === 'Enter' && selectedIds.size === 1) {
        const p = papers.find((x) => x.id === Array.from(selectedIds)[0]);
        if (p) onOpenPaper(p);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedIds, clipboard, currentFolder, filteredPapers, papers, notify, onReload, onOpenPaper]);

  // Rubber-band marquee box-select (框选)
  const handleAreaMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-paper-card="true"]')) return;
    const rect = areaRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sx = e.clientX - rect.left + (areaRef.current?.scrollLeft ?? 0);
    const sy = e.clientY - rect.top + (areaRef.current?.scrollTop ?? 0);
    if (!e.ctrlKey && !e.shiftKey) setSelectedIds(new Set());
    setMarquee({ startX: sx, startY: sy, currX: sx, currY: sy });
  };

  useEffect(() => {
    if (!marquee) return;
    const onMove = (e: MouseEvent) => {
      const container = areaRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const cx = e.clientX - rect.left + container.scrollLeft;
      const cy = e.clientY - rect.top + container.scrollTop;
      setMarquee((prev) => (prev ? { ...prev, currX: cx, currY: cy } : null));

      const left = Math.min(marquee.startX, cx);
      const right = Math.max(marquee.startX, cx);
      const top = Math.min(marquee.startY, cy);
      const bottom = Math.max(marquee.startY, cy);

      const hits = new Set<string>();
      itemRefs.current.forEach((el, id) => {
        const er = el.getBoundingClientRect();
        const elLeft = er.left - rect.left + container.scrollLeft;
        const elTop = er.top - rect.top + container.scrollTop;
        const elRight = elLeft + er.width;
        const elBottom = elTop + er.height;
        if (elRight >= left && elLeft <= right && elBottom >= top && elTop <= bottom) {
          hits.add(id);
        }
      });
      setSelectedIds(hits);
    };
    const onUp = () => setMarquee(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [marquee]);

  const handlePaperClick = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    } else if (e.shiftKey && selectedIds.size > 0) {
      const ids = filteredPapers.map((p) => p.id);
      const lastSelected = Array.from(selectedIds)[selectedIds.size - 1];
      const a = ids.indexOf(lastSelected);
      const b = ids.indexOf(id);
      if (a >= 0 && b >= 0) {
        const [s, end] = a < b ? [a, b] : [b, a];
        setSelectedIds(new Set(ids.slice(s, end + 1)));
      }
    } else {
      setSelectedIds(new Set([id]));
    }
  };

  const commitPaperRename = async (paperId: string) => {
    const t = renamePaperText.trim();
    setRenamingPaperId(null);
    if (!t) return;
    try {
      await api.updatePaper(paperId, { title: t, renameFileOnDisk: true });
      notify('文献与本地文件已重命名（原件副本未变）');
      onReload();
    } catch (err) {
      notify(`重命名失败: ${(err as Error).message}`);
    }
  };

  const commitFolderRename = async (rel: string) => {
    const n = renameFolderText.trim();
    setRenamingFolderRel(null);
    if (!n) return;
    try {
      const res = await api.renameFolder(rel, n);
      if (currentFolder === rel) onSelectFolder(res.folder.rel_path);
      notify(`文件夹已重命名为: ${res.folder.name}`);
      onReload();
    } catch (err) {
      notify(`重命名失败: ${(err as Error).message}`);
    }
  };

  const handleCreateFolder = async () => {
    if (!newFolderName.trim()) {
      setNewFolderParent(null);
      return;
    }
    try {
      const res = await api.createFolder(newFolderParent || '', newFolderName.trim());
      setNewFolderParent(null);
      setNewFolderName('');
      onSelectFolder(res.folder.rel_path);
      notify(`已在硬盘创建真实文件夹: ${res.folder.rel_path}`);
      onReload();
    } catch (err) {
      notify(`创建失败: ${(err as Error).message}`);
    }
  };

  const handleImportUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const dst = currentFolder === '__ALL__' ? '' : currentFolder;
    try {
      const res = await api.importFiles(files, dst);
      notify(`已导入 ${res.papers.length} 份文件并保存只读原件副本`);
      onReload();
    } catch (err) {
      notify(`导入失败: ${(err as Error).message}`);
    }
  };

  const handleDropOnFolder = async (e: React.DragEvent, targetRel: string) => {
    e.preventDefault();
    setDragOverFolder(null);
    const kind = e.dataTransfer.getData('application/x-e2p-kind');
    if (kind === 'folder') {
      const srcRel = e.dataTransfer.getData('application/x-e2p-folder');
      if (!srcRel || srcRel === targetRel) return;
      try {
        await api.moveFolder(srcRel, targetRel);
        notify(`已移动文件夹 ${srcRel} -> ${targetRel || '根目录'}`);
        onReload();
      } catch (err) {
        notify(`移动失败: ${(err as Error).message}`);
      }
      return;
    }
    if (kind === 'paper') {
      const rawIds = e.dataTransfer.getData('application/x-e2p-papers');
      try {
        const ids = JSON.parse(rawIds) as string[];
        if (ids.length > 0) {
          await api.movePapers(ids, targetRel);
          notify(`已移动 ${ids.length} 篇文献至 ${targetRel || '根目录'}`);
          onReload();
        }
      } catch (err) {
        notify(`移动失败: ${(err as Error).message}`);
      }
      return;
    }
    // External desktop files dragged straight into folder!
    if (e.dataTransfer.files?.length > 0) {
      await handleImportUpload(e.dataTransfer.files);
    }
  };

  const copyCiteKey = (e: React.MouseEvent, p: PaperRecord) => {
    e.stopPropagation();
    const text = `@${p.cite_key}`;
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(p.id);
    notify(`已复制温医大 Typst 引用键: ${text}`);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const toggleStar = async (e: React.MouseEvent, p: PaperRecord) => {
    e.stopPropagation();
    await api.updatePaper(p.id, { starred: !p.starred });
    onReload();
  };

  const toggleRead = async (e: React.MouseEvent, p: PaperRecord) => {
    e.stopPropagation();
    await api.updatePaper(p.id, { is_read: !p.is_read });
    onReload();
  };

  // Build folder tree recursively
  const renderFolderBranch = (parentRel: string, depth: number) => {
    const children = folders
      .filter((f) => f.parent_rel === parentRel)
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
    return children.map((f) => {
      const active = currentFolder === f.rel_path;
      const isOver = dragOverFolder === f.rel_path;
      return (
        <div key={f.id}>
          <div
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-e2p-kind', 'folder');
              e.dataTransfer.setData('application/x-e2p-folder', f.rel_path);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOverFolder(f.rel_path);
            }}
            onDragLeave={() => setDragOverFolder(null)}
            onDrop={(e) => handleDropOnFolder(e, f.rel_path)}
            onClick={() => onSelectFolder(f.rel_path)}
            onDoubleClick={() => {
              setRenamingFolderRel(f.rel_path);
              setRenameFolderText(f.name);
            }}
            style={{ paddingLeft: `${10 + depth * 14}px` }}
            className={`group flex cursor-pointer items-center justify-between gap-1.5 rounded-lg py-1.5 pr-2 text-xs transition ${
              active
                ? 'bg-blue-50 font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            } ${isOver ? 'ring-2 ring-blue-500' : ''}`}
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              {active ? <FolderOpen className="h-3.5 w-3.5 shrink-0 text-blue-600" /> : <Folder className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
              {renamingFolderRel === f.rel_path ? (
                <input
                  autoFocus
                  value={renameFolderText}
                  onChange={(e) => setRenameFolderText(e.target.value)}
                  onBlur={() => commitFolderRename(f.rel_path)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitFolderRename(f.rel_path);
                    if (e.key === 'Escape') setRenamingFolderRel(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="w-full rounded border border-blue-400 bg-white px-1 py-0.5 text-xs text-slate-900 outline-none dark:bg-slate-900 dark:text-slate-100"
                />
              ) : (
                <span className="truncate">{f.name}</span>
              )}
            </div>
            <div className="flex items-center gap-1">
              <span className="text-[10px] text-slate-400 group-hover:hidden">{f.paper_count ?? 0}</span>
              <button
                title="重命名"
                onClick={(e) => {
                  e.stopPropagation();
                  setRenamingFolderRel(f.rel_path);
                  setRenameFolderText(f.name);
                }}
                className="hidden rounded p-0.5 hover:bg-slate-200 group-hover:inline-flex dark:hover:bg-slate-700"
              >
                <Pencil className="h-3 w-3" />
              </button>
              <button
                title="新建子文件夹"
                onClick={(e) => {
                  e.stopPropagation();
                  setNewFolderParent(f.rel_path);
                  setNewFolderName('');
                }}
                className="hidden rounded p-0.5 hover:bg-slate-200 group-hover:inline-flex dark:hover:bg-slate-700"
              >
                <FolderPlus className="h-3 w-3" />
              </button>
              <button
                title="删除文件夹"
                onClick={(e) => {
                  e.stopPropagation();
                  if (confirm(`确定删除文件夹 "${f.rel_path}" 及其硬盘上的文献吗？`)) {
                    api.deleteFolder(f.rel_path).then(() => {
                      if (currentFolder === f.rel_path) onSelectFolder('__ALL__');
                      onReload();
                    });
                  }
                }}
                className="hidden rounded p-0.5 text-rose-500 hover:bg-rose-100 group-hover:inline-flex dark:hover:bg-rose-950"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>
          {renderFolderBranch(f.rel_path, depth + 1)}
        </div>
      );
    });
  };

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left True-Folder Sidebar */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2.5 dark:border-slate-800">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">真物理文件夹（实时同步）</span>
          <div className="flex items-center gap-1">
            <button
              title="新建文件夹"
              onClick={() => {
                setNewFolderParent(currentFolder === '__ALL__' ? '' : currentFolder);
                setNewFolderName('');
              }}
              className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
            <button
              title="在资源管理器中打开 data/library"
              onClick={() => api.revealFolder(currentFolder === '__ALL__' ? '' : currentFolder)}
              className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <FolderOpen className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-0.5 overflow-y-auto p-2">
          <div
            onClick={() => onSelectFolder('__ALL__')}
            className={`flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-xs ${
              currentFolder === '__ALL__'
                ? 'bg-blue-50 font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <span className="flex items-center gap-1.5">
              <FileText className="h-3.5 w-3.5" /> 全部文献
            </span>
            <span className="text-[10px] text-slate-400">{totalCount}</span>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOverFolder('');
            }}
            onDragLeave={() => setDragOverFolder(null)}
            onDrop={(e) => handleDropOnFolder(e, '')}
            onClick={() => onSelectFolder('')}
            className={`flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-xs ${
              currentFolder === ''
                ? 'bg-blue-50 font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            } ${dragOverFolder === '' ? 'ring-2 ring-blue-500' : ''}`}
          >
            <span className="flex items-center gap-1.5">
              <Folder className="h-3.5 w-3.5 text-slate-400" /> 根目录 / 未分类
            </span>
            <span className="text-[10px] text-slate-400">{rootCount}</span>
          </div>

          <div className="my-1.5 h-px bg-slate-100 dark:bg-slate-800" />

          {renderFolderBranch('', 0)}

          {newFolderParent !== null && (
            <div className="mt-2 rounded-lg border border-blue-300 bg-blue-50/50 p-2 dark:border-blue-700 dark:bg-blue-950/30">
              <div className="mb-1 text-[10px] text-slate-500">新建文件夹于: {newFolderParent || '根目录'}</div>
              <input
                autoFocus
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCreateFolder();
                  if (e.key === 'Escape') setNewFolderParent(null);
                }}
                placeholder="输入文件夹名回车"
                className="w-full rounded border border-blue-400 bg-white px-2 py-1 text-xs outline-none dark:bg-slate-900"
              />
            </div>
          )}
        </div>

        {/* Subtle bottom-left settings & quick bib sync */}
        <div className="flex items-center justify-between border-t border-slate-100 px-2.5 py-2 text-[11px] dark:border-slate-800">
          <button
            onClick={() => api.syncBib().then((r) => notify(`已同步 ${r.count} 篇至 ref.bib`)).catch((e) => notify(e.message))}
            className="badge-nowrap inline-flex items-center gap-1 rounded-md px-2 py-1 text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
          >
            <FileCode2 className="h-3.5 w-3.5" /> 同步 ref.bib
          </button>
          <button
            onClick={onOpenSettings}
            className="badge-nowrap rounded-md px-2 py-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            设置
          </button>
        </div>
      </aside>

      {/* Main Explorer Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-slate-50 dark:bg-slate-950">
        {/* Toolbar & Filters */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1.5 h-3.5 w-3.5 text-slate-400" />
              <input
                value={filterQ}
                onChange={(e) => setFilterQ(e.target.value)}
                placeholder="筛选标题 / 作者 / 期刊 / @键"
                className="w-52 rounded-lg border border-slate-200 bg-slate-50 py-1 pl-8 pr-2.5 text-xs outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-800"
              />
            </div>

            <div className="flex overflow-hidden rounded-lg border border-slate-200 text-xs dark:border-slate-700">
              {([
                ['all', '全部'],
                ['unread', '未读'],
                ['starred', '星标'],
              ] as const).map(([val, label]) => (
                <button
                  key={val}
                  onClick={() => setStatusFilter(val)}
                  className={`badge-nowrap px-2.5 py-1 ${
                    statusFilter === val
                      ? 'bg-slate-900 text-white dark:bg-blue-600'
                      : 'bg-white text-slate-600 hover:bg-slate-50 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              onClick={() => setQ1Only((v) => !v)}
              className={`badge-nowrap rounded-lg border px-2.5 py-1 text-xs ${
                q1Only
                  ? 'border-rose-300 bg-rose-50 font-medium text-rose-700 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300'
                  : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              1区 / Q1
            </button>

            <input
              value={minIf}
              onChange={(e) => setMinIf(e.target.value)}
              placeholder="IF ≥"
              className="w-16 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs outline-none dark:border-slate-700 dark:bg-slate-800"
            />

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              <option value="created_desc">最新入库</option>
              <option value="if_desc">影响因子从高到低</option>
              <option value="year_desc">发表年份</option>
              <option value="title_asc">标题 A-Z</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            {selectedIds.size > 0 && (
              <div className="mr-1 flex items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-xs text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
                <span className="badge-nowrap">已选 {selectedIds.size}</span>
                <button
                  title="复制 (Ctrl+C)"
                  onClick={() => setClipboard({ mode: 'copy', ids: Array.from(selectedIds) })}
                  className="rounded p-0.5 hover:bg-blue-100"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <button
                  title="剪切 (Ctrl+X)"
                  onClick={() => setClipboard({ mode: 'cut', ids: Array.from(selectedIds) })}
                  className="rounded p-0.5 hover:bg-blue-100"
                >
                  <Scissors className="h-3.5 w-3.5" />
                </button>
                <button
                  title="删除 (Delete)"
                  onClick={() => {
                    if (confirm(`删除选中的 ${selectedIds.size} 篇文献？`)) {
                      api.deletePapers(Array.from(selectedIds)).then(() => {
                        setSelectedIds(new Set());
                        onReload();
                      });
                    }
                  }}
                  className="rounded p-0.5 text-rose-600 hover:bg-rose-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.html,.htm,.md,.txt,.png,.jpg,.jpeg,.webp"
              className="hidden"
              onChange={(e) => {
                handleImportUpload(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              className="badge-nowrap inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700"
            >
              <Upload className="h-3.5 w-3.5" /> 导入本地文献
            </button>
            <button
              title="刷新"
              onClick={onReload}
              className="rounded-lg border border-slate-200 p-1 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <div className="flex overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
              <button
                title="卡片视图"
                onClick={() => setViewMode('grid')}
                className={`p-1 ${viewMode === 'grid' ? 'bg-slate-200 dark:bg-slate-700' : 'bg-white dark:bg-slate-800'}`}
              >
                <Grid2x2 className="h-3.5 w-3.5" />
              </button>
              <button
                title="表格视图"
                onClick={() => setViewMode('table')}
                className={`p-1 ${viewMode === 'table' ? 'bg-slate-200 dark:bg-slate-700' : 'bg-white dark:bg-slate-800'}`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Selection / Marquee Canvas */}
        <div
          ref={areaRef}
          onMouseDown={handleAreaMouseDown}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            if (e.dataTransfer.files?.length > 0) {
              e.preventDefault();
              handleImportUpload(e.dataTransfer.files);
            }
          }}
          className="relative flex-1 select-none overflow-y-auto p-4"
        >
          {marquee && (
            <div
              className="pointer-events-none absolute z-30 rounded border border-blue-500 bg-blue-500/15"
              style={{
                left: Math.min(marquee.startX, marquee.currX),
                top: Math.min(marquee.startY, marquee.currY),
                width: Math.abs(marquee.currX - marquee.startX),
                height: Math.abs(marquee.currY - marquee.startY),
              }}
            />
          )}

          {filteredPapers.length === 0 ? (
            <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-200 text-sm text-slate-400 dark:border-slate-800">
              <FileText className="h-8 w-8 opacity-50" />
              <span>当前文件夹暂无文献 — 拖拽 PDF 到此处、点击「导入本地文献」或前往「在线检索」获取</span>
            </div>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {filteredPapers.map((p) => {
                const selected = selectedIds.has(p.id);
                const isCut = clipboard?.mode === 'cut' && clipboard.ids.includes(p.id);
                const TypeIcon =
                  p.file_type === 'html' ? Globe : p.file_type === 'image' ? ImageIcon : FileText;
                return (
                  <div
                    key={p.id}
                    ref={(el) => {
                      if (el) itemRefs.current.set(p.id, el);
                      else itemRefs.current.delete(p.id);
                    }}
                    data-paper-card="true"
                    draggable
                    onDragStart={(e) => {
                      const ids = selected ? Array.from(selectedIds) : [p.id];
                      e.dataTransfer.setData('application/x-e2p-kind', 'paper');
                      e.dataTransfer.setData('application/x-e2p-papers', JSON.stringify(ids));
                    }}
                    onClick={(e) => handlePaperClick(e, p.id)}
                    onDoubleClick={() => onOpenPaper(p)}
                    className={`group flex cursor-pointer flex-col gap-2 rounded-xl border bg-white p-3.5 transition dark:bg-slate-900 ${
                      selected
                        ? 'border-blue-500 ring-2 ring-blue-500/20'
                        : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700'
                    } ${isCut ? 'opacity-50' : ''}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <button
                          title={p.is_read ? '标为未读' : '标为已读'}
                          onClick={(e) => toggleRead(e, p)}
                          className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full transition ${
                            p.is_read ? 'bg-slate-300 dark:bg-slate-600' : 'bg-blue-600'
                          }`}
                        />
                        {renamingPaperId === p.id ? (
                          <input
                            autoFocus
                            value={renamePaperText}
                            onChange={(e) => setRenamePaperText(e.target.value)}
                            onBlur={() => commitPaperRename(p.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitPaperRename(p.id);
                              if (e.key === 'Escape') setRenamingPaperId(null);
                            }}
                            onClick={(e) => e.stopPropagation()}
                            className="w-full rounded border border-blue-400 bg-white px-1.5 py-0.5 text-sm outline-none dark:bg-slate-800"
                          />
                        ) : (
                          <h3 className="line-clamp-2 text-[13px] font-semibold leading-snug text-slate-900 dark:text-slate-100">
                            {p.title}
                          </h3>
                        )}
                      </div>
                      <button onClick={(e) => toggleStar(e, p)} className="shrink-0 p-0.5">
                        <Star
                          className={`h-4 w-4 ${
                            p.starred ? 'fill-amber-400 text-amber-400' : 'text-slate-300 hover:text-amber-400'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {[p.authors.slice(0, 3).join(', '), p.year, p.journal].filter(Boolean).join(' · ') || '本地导入文献'}
                    </div>

                    <RankBadges
                      impactFactor={p.impact_factor}
                      jcrQuartile={p.jcr_quartile}
                      casDivision={p.cas_division}
                      casTop={p.cas_top}
                      chineseCore={p.chinese_core}
                      accessTier={p.access_tier}
                    />

                    <div className="mt-auto flex items-center justify-between border-t border-slate-100 pt-2 text-[11px] dark:border-slate-800">
                      <button
                        onClick={(e) => copyCiteKey(e, p)}
                        className="badge-nowrap inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 hover:bg-blue-100 hover:text-blue-700 dark:bg-slate-800 dark:text-slate-300"
                      >
                        {copiedKey === p.id ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                        @{p.cite_key}
                      </button>
                      <div className="flex items-center gap-1 text-slate-400">
                        <TypeIcon className="h-3.5 w-3.5" />
                        <button
                          title="在资源管理器中定位文件"
                          onClick={(e) => {
                            e.stopPropagation();
                            api.revealPaper(p.id);
                          }}
                          className="rounded p-0.5 opacity-0 hover:bg-slate-100 group-hover:opacity-100 dark:hover:bg-slate-800"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                        </button>
                        <button
                          title="重命名 (F2)"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRenamingPaperId(p.id);
                            setRenamePaperText(p.title);
                          }}
                          className="rounded p-0.5 opacity-0 hover:bg-slate-100 group-hover:opacity-100 dark:hover:bg-slate-800"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-800/50">
                  <tr>
                    <th className="w-10 px-3 py-2">状态</th>
                    <th className="px-3 py-2">标题</th>
                    <th className="w-28 px-3 py-2">期刊</th>
                    <th className="w-14 px-3 py-2">年份</th>
                    <th className="w-40 px-3 py-2">影响因子 / 分区</th>
                    <th className="w-36 px-3 py-2">Typst 引用键</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredPapers.map((p) => {
                    const selected = selectedIds.has(p.id);
                    return (
                      <tr
                        key={p.id}
                        ref={(el) => {
                          if (el) itemRefs.current.set(p.id, el);
                          else itemRefs.current.delete(p.id);
                        }}
                        data-paper-card="true"
                        draggable
                        onDragStart={(e) => {
                          const ids = selected ? Array.from(selectedIds) : [p.id];
                          e.dataTransfer.setData('application/x-e2p-kind', 'paper');
                          e.dataTransfer.setData('application/x-e2p-papers', JSON.stringify(ids));
                        }}
                        onClick={(e) => handlePaperClick(e, p.id)}
                        onDoubleClick={() => onOpenPaper(p)}
                        className={`cursor-pointer ${
                          selected
                            ? 'bg-blue-50 dark:bg-blue-950/40'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5">
                            <button onClick={(e) => toggleRead(e, p)} className={`h-2 w-2 rounded-full ${p.is_read ? 'bg-slate-300' : 'bg-blue-600'}`} />
                            <button onClick={(e) => toggleStar(e, p)}>
                              <Star className={`h-3.5 w-3.5 ${p.starred ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`} />
                            </button>
                          </div>
                        </td>
                        <td className="max-w-md truncate px-3 py-2 font-medium text-slate-900 dark:text-slate-100">{p.title}</td>
                        <td className="max-w-[120px] truncate px-3 py-2 text-slate-500">{p.journal || '-'}</td>
                        <td className="px-3 py-2 text-slate-500">{p.year || '-'}</td>
                        <td className="px-3 py-2">
                          <RankBadges impactFactor={p.impact_factor} jcrQuartile={p.jcr_quartile} casDivision={p.cas_division} casTop={p.cas_top} />
                        </td>
                        <td className="px-3 py-2">
                          <button
                            onClick={(e) => copyCiteKey(e, p)}
                            className="badge-nowrap rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] hover:bg-blue-100 hover:text-blue-700 dark:bg-slate-800"
                          >
                            @{p.cite_key}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
