import type {
  AnnotationItem,
  AnnotationKind,
  AppConfig,
  CitationGraph,
  FolderNode,
  PaperRecord,
  SearchResult,
  SnippetItem,
} from './types';

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  health: () => req<{ ok: boolean; version: string; dataDir: string; libraryDir: string; paperCount: number }>('/api/health'),

  listFolders: () =>
    req<{ folders: FolderNode[]; rootCount: number; totalCount: number; libraryDir: string }>('/api/folders'),
  createFolder: (parentRel: string, name: string) =>
    req<{ folder: FolderNode }>('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentRel, name }),
    }),
  renameFolder: (relPath: string, newName: string) =>
    req<{ folder: FolderNode }>('/api/folders/rename', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath, newName }),
    }),
  moveFolder: (srcRel: string, targetParentRel: string) =>
    req<{ folder: FolderNode }>('/api/folders/move', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ srcRel, targetParentRel }),
    }),
  reorderFolders: (parentRel: string, orderedRelPaths: string[]) =>
    req<{ folders: FolderNode[] }>('/api/folders/reorder', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentRel, orderedRelPaths }),
    }),
  deleteFolder: (relPath: string) =>
    req<{ ok: boolean; deletedPapers: number }>('/api/folders', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath }),
    }),
  revealFolder: (relPath: string) =>
    req<{ ok: boolean; path: string }>('/api/folders/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath }),
    }),

  listPapers: (params: Record<string, string | undefined>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, v);
    }
    return req<{ papers: PaperRecord[]; total: number }>(`/api/papers?${qs.toString()}`);
  },
  getPaper: (id: string) =>
    req<{ paper: PaperRecord; integrity: { valid: boolean; expected: string; actual: string } | null }>(`/api/papers/${id}`),
  updatePaper: (id: string, patch: Partial<PaperRecord> & { renameFileOnDisk?: boolean }) =>
    req<{ paper: PaperRecord }>(`/api/papers/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  importFiles: async (files: FileList | File[], folder: string) => {
    const fd = new FormData();
    fd.append('folder', folder);
    for (const f of Array.from(files)) fd.append('files', f);
    return req<{ papers: PaperRecord[] }>('/api/papers/import', { method: 'POST', body: fd });
  },
  attachFile: async (paperId: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return req<{ paper: PaperRecord }>(`/api/papers/${paperId}/attach`, { method: 'POST', body: fd });
  },
  openExternal: (url: string) =>
    req<{ ok: boolean }>('/api/open-external', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    }),
  revealExport: (filename: string) =>
    req<{ ok: boolean; path: string }>('/api/exports/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename }),
    }),
  movePapers: (paperIds: string[], targetFolder: string) =>
    req<{ papers: PaperRecord[] }>('/api/papers/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paperIds, targetFolder }),
    }),
  copyPapers: (paperIds: string[], targetFolder: string) =>
    req<{ papers: PaperRecord[] }>('/api/papers/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paperIds, targetFolder }),
    }),
  deletePapers: (paperIds: string[]) =>
    req<{ ok: boolean; deleted: number }>('/api/papers', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paperIds }),
    }),
  revealPaper: (id: string) => req<{ ok: boolean }>(`/api/papers/${id}/reveal`, { method: 'POST' }),

  searchOnline: (q: string, sources: string[], oaOnly: boolean, limit = 12) => {
    const qs = new URLSearchParams({ q, sources: sources.join(','), oaOnly: String(oaOnly), limit: String(limit) });
    return req<{ results: SearchResult[]; errors: Record<string, string> }>(`/api/search?${qs.toString()}`);
  },
  fetchPaper: (input: string, folder: string, hints?: Record<string, unknown>) =>
    req<{
      paper: PaperRecord;
      access_tier: string;
      downloaded: boolean;
      message: string;
      web_url: string;
      proxy_url?: string;
      needs_browser_capture?: boolean;
      candidate_pdf_urls?: string[];
    }>('/api/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input, folder, hints }),
    }),
  openInAppCapture: (paperId: string, url: string, title: string): boolean => {
    const w = window as unknown as { ipc?: { postMessage: (msg: string) => void } };
    if (w.ipc && typeof w.ipc.postMessage === 'function') {
      w.ipc.postMessage(JSON.stringify({ action: 'open_capture', paperId, url, title }));
      return true;
    }
    return false;
  },

  listAnnotations: (paperId: string) => req<{ items: AnnotationItem[] }>(`/api/papers/${paperId}/annotations`),
  addAnnotation: (paperId: string, body: { page: number; kind: AnnotationKind; color: string; payload: Record<string, unknown> }) =>
    req<{ item: AnnotationItem }>(`/api/papers/${paperId}/annotations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deleteAnnotation: (paperId: string, annId: string) =>
    req<{ ok: boolean }>(`/api/papers/${paperId}/annotations/${annId}`, { method: 'DELETE' }),
  exportAnnotatedPdf: (paperId: string) =>
    req<{ ok: boolean; path: string; filename: string }>(`/api/papers/${paperId}/export-annotated`, { method: 'POST' }),

  listSnippets: (paperId: string) => req<{ items: SnippetItem[] }>(`/api/papers/${paperId}/snippets`),
  addSnippet: (paperId: string, body: { page?: number | null; textContent?: string; imageBase64?: string; note?: string }) =>
    req<{ item: SnippetItem }>(`/api/papers/${paperId}/snippets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deleteSnippet: (paperId: string, snipId: string) =>
    req<{ ok: boolean }>(`/api/papers/${paperId}/snippets/${snipId}`, { method: 'DELETE' }),

  getCitations: (paperId: string) =>
    req<{ cite_key: string; formats: Record<string, string> }>(`/api/papers/${paperId}/cite`),
  syncBib: (target?: string, folder?: string) =>
    req<{ ok: boolean; primaryPath: string; targetPath: string; count: number }>('/api/bib/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, folder }),
    }),

  getGraph: (paperId: string, limit = 14) => req<CitationGraph>(`/api/papers/${paperId}/graph?limit=${limit}`),

  translate: (text: string, targetLang?: string) =>
    req<{ translated: string; provider: string }>('/api/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, targetLang }),
    }),
  ocrTranslate: (imageBase64: string, targetLang?: string) =>
    req<{ ocrText: string; translated: string; provider: string }>('/api/ocr-translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64, targetLang }),
    }),
  triggerBilingual: (paperId: string) =>
    req<{ available: boolean; fileUrl?: string; message: string; installHint?: string }>(
      `/api/papers/${paperId}/bilingual`,
      { method: 'POST' }
    ),

  refreshRank: (paperId: string) =>
    req<{ found: boolean; paper: PaperRecord }>(`/api/ranks/refresh/${paperId}`, { method: 'POST' }),

  getConfig: () =>
    req<{ config: AppConfig; paths: { dataDir: string; libraryDir: string; originalsDir: string; exportsDir: string } }>('/api/config'),
  updateConfig: (patch: Partial<AppConfig>) =>
    req<{ config: AppConfig }>('/api/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  migrateData: (newDataDir: string) =>
    req<{ ok: boolean; dataDir: string; config: AppConfig }>('/api/config/migrate-data', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newDataDir }),
    }),
};
