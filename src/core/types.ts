export type AccessTier = 'free_oa' | 'free_web' | 'paid_link';
export type FileType = 'pdf' | 'html' | 'md' | 'txt' | 'image' | 'link';
export type AnnotationKind = 'highlight' | 'ink' | 'note' | 'image' | 'link';

export interface PaidProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
  notes?: string;
}

export interface McpBridgeConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
  enabled: boolean;
  description?: string;
}

export interface TranslateConfig {
  provider: 'free' | 'openai' | 'deepl' | 'ollama';
  apiKey: string;
  baseUrl: string;
  model: string;
  targetLang: string;
}

export interface AppConfig {
  port: number;
  dataDir: string;
  easyScholarKey: string;
  openAlexApiKey: string;
  userEmail: string;
  semanticScholarKey: string;
  campusProxyPrefix: string;
  paidProviders: PaidProviderConfig[];
  mcpBridges: McpBridgeConfig[];
  translate: TranslateConfig;
  bibSyncTarget: string;
  autoSyncBib: boolean;
  renameTemplate: string;
  defaultSources: string[];
}

export interface FolderNode {
  id: string;
  rel_path: string;
  name: string;
  parent_rel: string;
  sort_order: number;
  paper_count?: number;
  created_at: string;
  updated_at: string;
}

export interface JournalRank {
  norm_name: string;
  display_name: string;
  issn: string;
  impact_factor: number | null;
  if_5yr: number | null;
  jcr_quartile: string;
  cas_division: string;
  cas_top: boolean;
  chinese_core: string;
  source: string;
  updated_at: string;
}

export interface PaperRecord {
  id: string;
  cite_key: string;
  title: string;
  authors: string[];
  year: number | null;
  journal: string;
  volume: string;
  issue: string;
  pages: string;
  doi: string;
  pmid: string;
  pmcid: string;
  arxiv_id: string;
  openalex_id: string;
  s2_id: string;
  url: string;
  pdf_url: string;
  abstract: string;
  language: 'en-US' | 'zh-CN';
  access_tier: AccessTier;
  folder_rel: string;
  file_rel: string;
  original_rel: string;
  original_sha256: string;
  file_type: FileType;
  impact_factor: number | null;
  if_5yr: number | null;
  jcr_quartile: string;
  cas_division: string;
  cas_top: boolean;
  chinese_core: string;
  starred: boolean;
  is_read: boolean;
  tags: string[];
  note: string;
  created_at: string;
  updated_at: string;
}

export interface SearchResult {
  key: string;
  source: string;
  sources: string[];
  title: string;
  authors: string[];
  year: number | null;
  journal: string;
  volume?: string;
  issue?: string;
  pages?: string;
  issn?: string;
  doi: string;
  pmid: string;
  pmcid: string;
  arxiv_id: string;
  openalex_id: string;
  s2_id: string;
  url: string;
  pdf_url: string;
  abstract: string;
  cited_by_count?: number;
  access_tier: AccessTier;
  rank?: Partial<JournalRank> | null;
  in_library?: boolean;
  library_paper_id?: string;
}

export interface FetchOutcome {
  paper: PaperRecord;
  access_tier: AccessTier;
  downloaded: boolean;
  message: string;
  web_url: string;
  proxy_url?: string;
  needs_browser_capture?: boolean;
  candidate_pdf_urls?: string[];
}

export interface AnnotationItem {
  id: string;
  paper_id: string;
  page: number;
  kind: AnnotationKind;
  color: string;
  payload: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface SnippetItem {
  id: string;
  paper_id: string;
  page: number | null;
  kind: 'text' | 'image';
  text_content: string;
  image_rel: string;
  note: string;
  created_at: string;
}

export interface GraphNode {
  key: string;
  title: string;
  authors: string[];
  year: number | null;
  journal: string;
  doi: string;
  openalex_id: string;
  s2_id: string;
  url: string;
  pdf_url: string;
  cited_by_count?: number;
  relation: 'center' | 'parent' | 'child';
  in_library: boolean;
  library_paper_id?: string;
  impact_factor?: number | null;
  jcr_quartile?: string;
  cas_division?: string;
}

export interface CitationGraph {
  center: GraphNode;
  parents: GraphNode[];
  children: GraphNode[];
  edges: Array<{ source: string; target: string; direction: 'parent' | 'child' }>;
  source: string;
}

export interface PaperFilterOptions {
  folder?: string;
  includeSubfolders?: boolean;
  q?: string;
  starred?: boolean;
  isRead?: boolean;
  minIf?: number;
  quartile?: string;
  casDivision?: string;
  sort?: 'created_desc' | 'year_desc' | 'if_desc' | 'title_asc' | 'updated_desc';
}
