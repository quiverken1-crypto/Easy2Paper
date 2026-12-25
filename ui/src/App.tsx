import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Globe2, Library, Link2, Loader2, Moon, Sun } from 'lucide-react';
import { api } from './api';
import { DiscoverPanel } from './components/DiscoverPanel';
import { LibraryExplorer } from './components/LibraryExplorer';
import { PaperReader } from './components/PaperReader';
import { SettingsModal } from './components/SettingsModal';
import type { FolderNode, PaperRecord } from './types';

type ViewMode = 'library' | 'discover' | 'reader';

function isFetchIdentifier(input: string): boolean {
  const s = input.trim();
  return (
    /^https?:\/\//i.test(s) ||
    /\b10\.\d{4,9}\//i.test(s) ||
    /^pmid:\s*\d+$/i.test(s) ||
    /^pmc\d{4,}$/i.test(s) ||
    /^arxiv:\s*\d{4}\.\d{4,5}/i.test(s) ||
    /^\d{6,9}$/.test(s)
  );
}

export default function App() {
  const [view, setView] = useState<ViewMode>('library');
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem('e2p_theme') === 'dark';
    } catch {
      return false;
    }
  });
  const [folders, setFolders] = useState<FolderNode[]>([]);
  const [papers, setPapers] = useState<PaperRecord[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [rootCount, setRootCount] = useState(0);
  const [currentFolder, setCurrentFolder] = useState('__ALL__');
  const [activePaper, setActivePaper] = useState<PaperRecord | null>(null);
  const [quickInput, setQuickInput] = useState('');
  const [quickFetching, setQuickFetching] = useState(false);
  const [omnibarSearch, setOmnibarSearch] = useState<{ q: string; seq: number } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<{ msg: string; actionLabel?: string; onAction?: () => void } | null>(null);

  const notify = useCallback((msg: string, action?: { label: string; onClick: () => void }) => {
    setToast({ msg, actionLabel: action?.label, onAction: action?.onClick });
    setTimeout(() => {
      setToast((prev) => (prev?.msg === msg ? null : prev));
    }, action ? 5500 : 3200);
  }, []);

  const reloadAll = useCallback(async () => {
    try {
      const [fRes, pRes] = await Promise.all([
        api.listFolders(),
        api.listPapers({ folder: '__ALL__' }),
      ]);
      setFolders(fRes.folders);
      setRootCount(fRes.rootCount);
      setTotalCount(fRes.totalCount);
      setPapers(pRes.papers);
      setActivePaper((prev) => {
        if (!prev) return null;
        return pRes.papers.find((p) => p.id === prev.id) || prev;
      });
    } catch (err) {
      notify(`加载文库失败: ${(err as Error).message}`);
    }
  }, [notify]);

  useEffect(() => {
    reloadAll();
    const es = new EventSource('/api/events');
    es.addEventListener('library_changed', (ev) => {
      reloadAll();
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { event?: string };
        if (data.event === 'captured') {
          notify('已自动捕获 PDF 入库并备份只读原件');
        }
      } catch {
        // ignore parse errors
      }
    });
    return () => es.close();
  }, [reloadAll]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('e2p_theme', dark ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  }, [dark]);

  const handleOpenPaper = useCallback((p: PaperRecord) => {
    setActivePaper(p);
    setView('reader');
  }, []);

  const handleQuickSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const input = quickInput.trim();
    if (!input) return;

    // Smart routing: URL/DOI/PMID/arXiv -> direct fetch; plain keywords -> switch to discover & search!
    if (!isFetchIdentifier(input)) {
      setOmnibarSearch({ q: input, seq: Date.now() });
      setView('discover');
      return;
    }

    setQuickFetching(true);
    try {
      const dst = currentFolder === '__ALL__' ? '' : currentFolder;
      const out = await api.fetchPaper(input, dst);
      setQuickInput('');
      if (out.needs_browser_capture && out.paper.pdf_url) {
        notify(out.message, {
          label: '浏览器捕获下载',
          onClick: () => {
            if (!api.openInAppCapture(out.paper.id, out.paper.pdf_url, out.paper.title)) {
              api.openExternal(out.paper.pdf_url);
            }
          },
        });
      } else {
        notify(out.message);
      }
      await reloadAll();
      handleOpenPaper(out.paper);
    } catch (err) {
      notify(`获取失败: ${(err as Error).message}`);
    } finally {
      setQuickFetching(false);
    }
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Top Omnibar */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600 text-white">
              <BookOpen className="h-4 w-4" />
            </div>
            <span className="badge-nowrap text-sm font-bold tracking-tight">Easy2Paper</span>
          </div>

          <nav className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 text-xs dark:bg-slate-800">
            <button
              onClick={() => setView('library')}
              className={`badge-nowrap inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                view === 'library'
                  ? 'bg-white text-blue-600 shadow-xs dark:bg-slate-900 dark:text-blue-400'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
              }`}
            >
              <Library className="h-3.5 w-3.5" /> 文库管理
            </button>
            <button
              onClick={() => setView('discover')}
              className={`badge-nowrap inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                view === 'discover'
                  ? 'bg-white text-blue-600 shadow-xs dark:bg-slate-900 dark:text-blue-400'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
              }`}
            >
              <Globe2 className="h-3.5 w-3.5" /> 检索获取
            </button>
            {activePaper && (
              <button
                onClick={() => setView('reader')}
                className={`badge-nowrap inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                  view === 'reader'
                    ? 'bg-white text-blue-600 shadow-xs dark:bg-slate-900 dark:text-blue-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" /> 阅读器
              </button>
            )}
          </nav>
        </div>

        {/* Smart Omnibar: Paste URL/DOI to fetch OR type keywords to search */}
        <form onSubmit={handleQuickSubmit} className="hidden max-w-md flex-1 items-center gap-1.5 md:flex">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute left-2.5 top-1.5 h-3.5 w-3.5 text-slate-400" />
            <input
              value={quickInput}
              onChange={(e) => setQuickInput(e.target.value)}
              placeholder="粘贴链接/DOI/PMID 获取，或输入关键词检索"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1 pl-8 pr-2.5 text-xs outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-800"
            />
          </div>
          <button
            type="submit"
            disabled={quickFetching || !quickInput.trim()}
            className="badge-nowrap inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {quickFetching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : !quickInput.trim() || isFetchIdentifier(quickInput) ? (
              '获取'
            ) : (
              '检索'
            )}
          </button>
        </form>

        <div className="flex items-center gap-2">
          <button
            title={dark ? '切换浅色主题' : '切换深色主题'}
            onClick={() => setDark((d) => !d)}
            className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        </div>
      </header>

      {/* Active Workspace — keep DiscoverPanel mounted so search results persist across views */}
      <main className="relative min-h-0 flex-1 overflow-hidden">
        <div className={view === 'library' ? 'h-full' : 'hidden'}>
          <LibraryExplorer
            folders={folders}
            papers={papers}
            currentFolder={currentFolder}
            onSelectFolder={setCurrentFolder}
            onOpenPaper={handleOpenPaper}
            onReload={reloadAll}
            notify={notify}
            onOpenSettings={() => setSettingsOpen(true)}
            totalCount={totalCount}
            rootCount={rootCount}
          />
        </div>
        <div className={view === 'discover' ? 'h-full' : 'hidden'}>
          <DiscoverPanel
            folders={folders}
            defaultFolder={currentFolder}
            externalSearch={omnibarSearch}
            onImported={reloadAll}
            onOpenPaper={handleOpenPaper}
            notify={notify}
          />
        </div>
        {view === 'reader' && activePaper && (
          <PaperReader
            paper={activePaper}
            onBack={() => setView('library')}
            onOpenPaper={handleOpenPaper}
            onReload={reloadAll}
            notify={notify}
          />
        )}
      </main>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        notify={notify}
        onDataChanged={reloadAll}
      />

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-3 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white shadow-xl dark:bg-blue-600">
          <span>{toast.msg}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              onClick={() => {
                toast.onAction?.();
                setToast(null);
              }}
              className="badge-nowrap rounded-md bg-white/20 px-2 py-0.5 text-[11px] font-semibold hover:bg-white/30"
            >
              {toast.actionLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
