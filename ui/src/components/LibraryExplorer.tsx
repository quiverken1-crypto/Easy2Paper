import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  ClipboardPaste,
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
  Sparkles,
  Star,
  Trash2,
  Upload,
  X,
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

type ContextMenuState =
  | { kind: 'paper'; x: number; y: number; paper: PaperRecord }
  | { kind: 'folder'; x: number; y: number; folder: FolderNode }
  | { kind: 'blank'; x: number; y: number }
  | null;

type DropZone = 'before' | 'inside' | 'after';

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
  const [dragHover, setDragHover] = useState<{ rel: string; zone: DropZone } | null>(null);
  const [marquee, setMarquee] = useState<MarqueeBox | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState>(null);
  const [pendingDelete, setPendingDelete] = useState<
    | { kind: 'papers'; ids: string[] }
    | { kind: 'folder'; rel: string; name: string }
    | null
  >(null);

  const areaRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Bug fix: clear selection & pending delete when switching folders
  useEffect(() => {
    setSelectedIds(new Set());
    setPendingDelete(null);
    setCtxMenu(null);
  }, [currentFolder]);

  // Dismiss context menu on global click or Escape
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('blur', close);
    };
  }, [ctxMenu]);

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

  const executePaste = async () => {
    if (!clipboard || clipboard.ids.length === 0) return;
    const dst = currentFolder === '__ALL__' ? '' : currentFolder;
    try {
      if (clipboard.mode === 'cut') {
        await api.movePapers(clipboard.ids, dst);
        notify(`已移动 ${clipboard.ids.length} 篇文献至 ${dst || '根目录'}`);
        setClipboard(null);
      } else {
        await api.copyPapers(clipboard.ids, dst);
        notify(`已粘贴复制 ${clipboard.ids.length} 篇文献至 ${dst || '根目录'}`);
      }
      onReload();
    } catch (err) {
      notify(`操作失败: ${(err as Error).message}`);
    }
  };

  // Keyboard shortcuts matching standard OS file explorer logic
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if (e.key === 'Escape') {
        setCtxMenu(null);
        setPendingDelete(null);
        return;
      }
      if (e.key === 'F2') {
        e.preventDefault();
        if (selectedIds.size === 1) {
          const id = Array.from(selectedIds)[0];
          const p = papers.find((x) => x.id === id);
          if (p) {
            setRenamingPaperId(p.id);
            setRenamePaperText(p.title);
          }
        } else if (currentFolder !== '__ALL__' && currentFolder !== '') {
          const f = folders.find((x) => x.rel_path === currentFolder);
          if (f) {
            setRenamingFolderRel(f.rel_path);
            setRenameFolderText(f.name);
          }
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
        executePaste();
      } else if (e.key === 'Delete' && selectedIds.size > 0) {
        e.preventDefault();
        setPendingDelete({ kind: 'papers', ids: Array.from(selectedIds) });
      } else if (e.key === 'Enter' && selectedIds.size === 1) {
        const p = papers.find((x) => x.id === Array.from(selectedIds)[0]);
        if (p) onOpenPaper(p);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIds, clipboard, currentFolder, filteredPapers, papers, folders, notify, onReload, onOpenPaper]);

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
      else if (currentFolder.startsWith(`${rel}/`)) {
        onSelectFolder(res.folder.rel_path + currentFolder.slice(rel.length));
      }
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

  // Bug fix: accept explicit destination folder for drag-drop directly onto any folder
  const handleImportUpload = async (files: FileList | null, targetFolderOverride?: string) => {
    if (!files || files.length === 0) return;
    const dst = targetFolderOverride !== undefined ? targetFolderOverride : currentFolder === '__ALL__' ? '' : currentFolder;
    try {
      const res = await api.importFiles(files, dst);
      notify(`已导入 ${res.papers.length} 份文件至「${dst || '根目录'}」并备份只读原件`);
      onReload();
    } catch (err) {
      notify(`导入失败: ${(err as Error).message}`);
    }
  };

  const confirmPendingDelete = async () => {
    if (!pendingDelete) return;
    try {
      if (pendingDelete.kind === 'papers') {
        await api.deletePapers(pendingDelete.ids);
        notify(`已删除 ${pendingDelete.ids.length} 篇文献`);
        setSelectedIds(new Set());
      } else {
        await api.deleteFolder(pendingDelete.rel);
        notify(`已删除文件夹「${pendingDelete.name}」`);
        if (currentFolder === pendingDelete.rel || currentFolder.startsWith(`${pendingDelete.rel}/`)) {
          onSelectFolder('__ALL__');
        }
      }
      setPendingDelete(null);
      onReload();
    } catch (err) {
      notify(`删除失败: ${(err as Error).message}`);
    }
  };

  const handleFolderDragOver = (e: React.DragEvent, targetRel: string, allowReorder: boolean) => {
    e.preventDefault();
    if (!allowReorder) {
      setDragHover({ rel: targetRel, zone: 'inside' });
      return;
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const yRatio = (e.clientY - rect.top) / Math.max(rect.height, 1);
    const zone: DropZone = yRatio < 0.25 ? 'before' : yRatio > 0.75 ? 'after' : 'inside';
    setDragHover({ rel: targetRel, zone });
  };

  const handleDropOnFolder = async (e: React.DragEvent, targetRel: string) => {
    e.preventDefault();
    const zone = dragHover?.rel === targetRel ? dragHover.zone : 'inside';
    setDragHover(null);
    const kind = e.dataTransfer.getData('application/x-e2p-kind');

    if (kind === 'folder') {
      const srcRel = e.dataTransfer.getData('application/x-e2p-folder');
      if (!srcRel || srcRel === targetRel) return;

      const srcNode = folders.find((f) => f.rel_path === srcRel);
      const tgtNode = folders.find((f) => f.rel_path === targetRel);

      // Sibling reorder (before / after)
      if ((zone === 'before' || zone === 'after') && tgtNode) {
        const targetParent = tgtNode.parent_rel;
        if (srcNode && srcNode.parent_rel === targetParent) {
          const siblings = folders
            .filter((f) => f.parent_rel === targetParent && f.rel_path !== srcRel)
            .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
            .map((f) => f.rel_path);
          const idx = siblings.indexOf(targetRel);
          if (idx >= 0) {
            const insertAt = zone === 'before' ? idx : idx + 1;
            siblings.splice(insertAt, 0, srcRel);
            await api.reorderFolders(targetParent, siblings);
            notify('已调整文件夹顺序');
            onReload();
            return;
          }
        }
        // Moving into target's parent if dropped before/after a folder in another parent
        try {
          await api.moveFolder(srcRel, targetParent);
          notify(`已移动文件夹至「${targetParent || '根目录'}」`);
          onReload();
        } catch (err) {
          notify(`移动失败: ${(err as Error).message}`);
        }
        return;
      }

      // Reparent inside target folder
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
          notify(`已移动 ${ids.length} 篇文献至「${targetRel || '根目录'}」`);
          onReload();
        }
      } catch (err) {
        notify(`移动失败: ${(err as Error).message}`);
      }
      return;
    }

    // External desktop files dragged straight onto this specific folder!
    if (e.dataTransfer.files?.length > 0) {
      await handleImportUpload(e.dataTransfer.files, targetRel);
    }
  };

  const copyCiteKey = (e: React.MouseEvent | null, p: PaperRecord) => {
    e?.stopPropagation();
    const text = `@${p.cite_key}`;
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(p.id);
    notify(`已复制温医大 Typst 引用键: ${text}`);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const toggleStar = async (e: React.MouseEvent | null, p: PaperRecord) => {
    e?.stopPropagation();
    await api.updatePaper(p.id, { starred: !p.starred });
    onReload();
  };

  const toggleRead = async (e: React.MouseEvent | null, p: PaperRecord) => {
    e?.stopPropagation();
    await api.updatePaper(p.id, { is_read: !p.is_read });
    onReload();
  };

  const openPaperCtx = (e: React.MouseEvent, p: PaperRecord) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedIds.has(p.id)) setSelectedIds(new Set([p.id]));
    setCtxMenu({ kind: 'paper', x: e.clientX, y: e.clientY, paper: p });
  };

  // Breadcrumb segments
  const breadcrumbs = currentFolder === '__ALL__' || currentFolder === '' ? [] : currentFolder.split('/');

  // Build folder tree recursively with 3-zone drop indicators
  const renderFolderBranch = (parentRel: string, depth: number) => {
    const children = folders
      .filter((f) => f.parent_rel === parentRel)
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
    return children.map((f) => {
      const active = currentFolder === f.rel_path;
      const hover = dragHover?.rel === f.rel_path ? dragHover.zone : null;
      return (
        <div key={f.id}>
          <div
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-e2p-kind', 'folder');
              e.dataTransfer.setData('application/x-e2p-folder', f.rel_path);
            }}
            onDragOver={(e) => handleFolderDragOver(e, f.rel_path, true)}
            onDragLeave={() => setDragHover((prev) => (prev?.rel === f.rel_path ? null : prev))}
            onDrop={(e) => handleDropOnFolder(e, f.rel_path)}
            onClick={() => onSelectFolder(f.rel_path)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setCtxMenu({ kind: 'folder', x: e.clientX, y: e.clientY, folder: f });
            }}
            onDoubleClick={() => {
              setRenamingFolderRel(f.rel_path);
              setRenameFolderText(f.name);
            }}
            style={{ paddingLeft: `${10 + depth * 14}px` }}
            className={`group relative flex cursor-pointer items-center justify-between gap-1.5 rounded-lg py-1.5 pr-2 text-xs transition ${
              active
                ? 'bg-blue-50 font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            } ${hover === 'inside' ? 'ring-2 ring-blue-500' : ''}`}
          >
            {hover === 'before' && <div className="pointer-events-none absolute left-2 right-2 top-0 h-0.5 rounded bg-blue-500" />}
            {hover === 'after' && <div className="pointer-events-none absolute bottom-0 left-2 right-2 h-0.5 rounded bg-blue-500" />}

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
                  setPendingDelete({ kind: 'folder', rel: f.rel_path, name: f.name });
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

  // Clamp context menu within viewport
  const menuStyle = ctxMenu
    ? {
        left: Math.min(ctxMenu.x, window.innerWidth - 200),
        top: Math.min(ctxMenu.y, window.innerHeight - 280),
      }
    : undefined;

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
            onDragOver={(e) => handleFolderDragOver(e, '', false)}
            onDragLeave={() => setDragHover((prev) => (prev?.rel === '' ? null : prev))}
            onDrop={(e) => handleDropOnFolder(e, '')}
            onClick={() => onSelectFolder('')}
            className={`flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-xs ${
              currentFolder === ''
                ? 'bg-blue-50 font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            } ${dragHover?.rel === '' ? 'ring-2 ring-blue-500' : ''}`}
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
                className="w-48 rounded-lg border border-slate-200 bg-slate-50 py-1 pl-8 pr-2.5 text-xs outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-800"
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
              className="w-14 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs outline-none dark:border-slate-700 dark:bg-slate-800"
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
            {clipboard && (
              <div className="flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                <span className="badge-nowrap">
                  {clipboard.mode === 'cut' ? '剪切' : '复制'} {clipboard.ids.length} 篇
                </span>
                <button
                  onClick={executePaste}
                  className="badge-nowrap inline-flex items-center gap-0.5 rounded bg-amber-200/70 px-1.5 py-0.5 font-medium hover:bg-amber-200 dark:bg-amber-800"
                >
                  <ClipboardPaste className="h-3 w-3" /> 粘贴
                </button>
                <button onClick={() => setClipboard(null)} className="rounded p-0.5 hover:bg-amber-200/60">
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}

            {selectedIds.size > 0 && (
              <div className="mr-1 flex items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-xs text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
                <span className="badge-nowrap">已选 {selectedIds.size}</span>
                <button
                  title="复制 (Ctrl+C)"
                  onClick={() => {
                    setClipboard({ mode: 'copy', ids: Array.from(selectedIds) });
                    notify(`已复制 ${selectedIds.size} 篇文献`);
                  }}
                  className="rounded p-0.5 hover:bg-blue-100 dark:hover:bg-blue-900"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <button
                  title="剪切 (Ctrl+X)"
                  onClick={() => {
                    setClipboard({ mode: 'cut', ids: Array.from(selectedIds) });
                    notify(`已剪切 ${selectedIds.size} 篇文献`);
                  }}
                  className="rounded p-0.5 hover:bg-blue-100 dark:hover:bg-blue-900"
                >
                  <Scissors className="h-3.5 w-3.5" />
                </button>
                <button
                  title="删除 (Delete)"
                  onClick={() => setPendingDelete({ kind: 'papers', ids: Array.from(selectedIds) })}
                  className="rounded p-0.5 text-rose-600 hover:bg-rose-100 dark:hover:bg-rose-950"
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
              className="rounded-lg border border-slate-200 p-1 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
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

        {/* Breadcrumb + Inline Soft-Guard Delete Bar */}
        <div className="flex min-h-[32px] items-center justify-between gap-2 border-b border-slate-200/70 bg-slate-100/60 px-4 py-1 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
          <div className="flex items-center gap-1 overflow-x-auto">
            <button onClick={() => onSelectFolder('__ALL__')} className="badge-nowrap hover:text-blue-600 hover:underline">
              全部文献
            </button>
            {currentFolder === '' && (
              <>
                <ChevronRight className="h-3 w-3 shrink-0 opacity-60" />
                <span className="badge-nowrap font-medium text-slate-800 dark:text-slate-200">根目录 / 未分类</span>
              </>
            )}
            {breadcrumbs.map((seg, i) => {
              const target = breadcrumbs.slice(0, i + 1).join('/');
              return (
                <span key={target} className="flex items-center gap-1">
                  <ChevronRight className="h-3 w-3 shrink-0 opacity-60" />
                  <button
                    onClick={() => onSelectFolder(target)}
                    className={`badge-nowrap hover:text-blue-600 hover:underline ${
                      i === breadcrumbs.length - 1 ? 'font-medium text-slate-800 dark:text-slate-200' : ''
                    }`}
                  >
                    {seg}
                  </button>
                </span>
              );
            })}
            <span className="ml-2 text-slate-400">· {filteredPapers.length} 篇</span>
          </div>

          {pendingDelete && (
            <div className="flex items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-rose-700 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
              <span className="badge-nowrap">
                {pendingDelete.kind === 'papers'
                  ? `确认删除选中的 ${pendingDelete.ids.length} 篇文献及其本地工作文件？`
                  : `确认删除文件夹「${pendingDelete.name}」及其中全部文献？`}
              </span>
              <button
                onClick={confirmPendingDelete}
                className="badge-nowrap rounded bg-rose-600 px-2 py-0.5 font-medium text-white hover:bg-rose-700"
              >
                确认删除
              </button>
              <button
                onClick={() => setPendingDelete(null)}
                className="badge-nowrap rounded border border-rose-200 bg-white px-2 py-0.5 text-slate-600 hover:bg-slate-50 dark:border-rose-800 dark:bg-slate-900 dark:text-slate-300"
              >
                取消
              </button>
            </div>
          )}
        </div>

        {/* Selection / Marquee Canvas */}
        <div
          ref={areaRef}
          onMouseDown={handleAreaMouseDown}
          onContextMenu={(e) => {
            if ((e.target as HTMLElement).closest('[data-paper-card="true"]')) return;
            e.preventDefault();
            setCtxMenu({ kind: 'blank', x: e.clientX, y: e.clientY });
          }}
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
              <span>当前文件夹暂无文献 — 拖拽 PDF 到此处、点击「导入本地文献」或前往「检索获取」</span>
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
                    onContextMenu={(e) => openPaperCtx(e, p)}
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
                      hasFile={Boolean(p.file_rel)}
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
                        onContextMenu={(e) => openPaperCtx(e, p)}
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

      {/* Windows-native Floating Right-Click Context Menu */}
      {ctxMenu && (
        <div
          style={menuStyle}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-48 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 text-xs shadow-xl dark:border-slate-700 dark:bg-slate-800"
        >
          {ctxMenu.kind === 'paper' && (
            <>
              <MenuItem label="打开阅读" onClick={() => { onOpenPaper(ctxMenu.paper); setCtxMenu(null); }} />
              <MenuItem label="重命名 (F2)" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => { setRenamingPaperId(ctxMenu.paper.id); setRenamePaperText(ctxMenu.paper.title); setCtxMenu(null); }} />
              <MenuItem label="复制 (Ctrl+C)" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => { setClipboard({ mode: 'copy', ids: Array.from(selectedIds.size ? selectedIds : [ctxMenu.paper.id]) }); setCtxMenu(null); }} />
              <MenuItem label="剪切 (Ctrl+X)" icon={<Scissors className="h-3.5 w-3.5" />} onClick={() => { setClipboard({ mode: 'cut', ids: Array.from(selectedIds.size ? selectedIds : [ctxMenu.paper.id]) }); setCtxMenu(null); }} />
              <div className="my-1 h-px bg-slate-100 dark:bg-slate-700" />
              <MenuItem label={ctxMenu.paper.is_read ? '标为未读' : '标为已读'} onClick={() => { toggleRead(null, ctxMenu.paper); setCtxMenu(null); }} />
              <MenuItem label={ctxMenu.paper.starred ? '取消星标' : '加星标'} icon={<Star className="h-3.5 w-3.5" />} onClick={() => { toggleStar(null, ctxMenu.paper); setCtxMenu(null); }} />
              <MenuItem label="复制 @引用键" onClick={() => { copyCiteKey(null, ctxMenu.paper); setCtxMenu(null); }} />
              <MenuItem
                label="刷新影响因子/分区"
                icon={<Sparkles className="h-3.5 w-3.5" />}
                onClick={() => {
                  api.refreshRank(ctxMenu.paper.id)
                    .then((r) => { notify(r.found ? '已更新期刊 IF / 分区' : '未查到该期刊数据'); onReload(); })
                    .catch((e) => notify((e as Error).message));
                  setCtxMenu(null);
                }}
              />
              <MenuItem label="在资源管理器中定位" icon={<FolderOpen className="h-3.5 w-3.5" />} onClick={() => { api.revealPaper(ctxMenu.paper.id); setCtxMenu(null); }} />
              <div className="my-1 h-px bg-slate-100 dark:bg-slate-700" />
              <MenuItem
                label="删除 (Delete)"
                danger
                icon={<Trash2 className="h-3.5 w-3.5" />}
                onClick={() => {
                  const ids = selectedIds.size ? Array.from(selectedIds) : [ctxMenu.paper.id];
                  setPendingDelete({ kind: 'papers', ids });
                  setCtxMenu(null);
                }}
              />
            </>
          )}

          {ctxMenu.kind === 'folder' && (
            <>
              <MenuItem label="新建子文件夹" icon={<FolderPlus className="h-3.5 w-3.5" />} onClick={() => { setNewFolderParent(ctxMenu.folder.rel_path); setNewFolderName(''); setCtxMenu(null); }} />
              <MenuItem label="重命名" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => { setRenamingFolderRel(ctxMenu.folder.rel_path); setRenameFolderText(ctxMenu.folder.name); setCtxMenu(null); }} />
              <MenuItem label="在资源管理器中打开" icon={<FolderOpen className="h-3.5 w-3.5" />} onClick={() => { api.revealFolder(ctxMenu.folder.rel_path); setCtxMenu(null); }} />
              <div className="my-1 h-px bg-slate-100 dark:bg-slate-700" />
              <MenuItem label="删除文件夹" danger icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => { setPendingDelete({ kind: 'folder', rel: ctxMenu.folder.rel_path, name: ctxMenu.folder.name }); setCtxMenu(null); }} />
            </>
          )}

          {ctxMenu.kind === 'blank' && (
            <>
              {clipboard && (
                <MenuItem label={`粘贴 ${clipboard.ids.length} 篇至此 (Ctrl+V)`} icon={<ClipboardPaste className="h-3.5 w-3.5" />} onClick={() => { executePaste(); setCtxMenu(null); }} />
              )}
              <MenuItem label="新建文件夹" icon={<FolderPlus className="h-3.5 w-3.5" />} onClick={() => { setNewFolderParent(currentFolder === '__ALL__' ? '' : currentFolder); setNewFolderName(''); setCtxMenu(null); }} />
              <MenuItem label="导入本地文献" icon={<Upload className="h-3.5 w-3.5" />} onClick={() => { fileInputRef.current?.click(); setCtxMenu(null); }} />
              <MenuItem label="在资源管理器中打开" icon={<FolderOpen className="h-3.5 w-3.5" />} onClick={() => { api.revealFolder(currentFolder === '__ALL__' ? '' : currentFolder); setCtxMenu(null); }} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function MenuItem({
  label,
  icon,
  danger,
  onClick,
}: {
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left transition hover:bg-slate-100 dark:hover:bg-slate-700 ${
        danger ? 'text-rose-600 dark:text-rose-400' : 'text-slate-700 dark:text-slate-200'
      }`}
    >
      <span className="w-3.5 shrink-0">{icon}</span>
      <span className="truncate">{label}</span>
    </button>
  );
}
