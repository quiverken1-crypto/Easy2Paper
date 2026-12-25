import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppConfig } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function getPackageRoot(): string {
  // dist/core/config.js -> package root is two levels up
  return path.resolve(__dirname, '..', '..');
}

export function getAppRoot(): string {
  if (process.env.EASY2PAPER_ROOT && process.env.EASY2PAPER_ROOT.trim()) {
    return path.resolve(process.env.EASY2PAPER_ROOT.trim());
  }
  return getPackageRoot();
}

export interface RuntimePaths {
  appRoot: string;
  packageRoot: string;
  dataDir: string;
  libraryDir: string;
  originalsDir: string;
  annotationsDir: string;
  snippetsDir: string;
  exportsDir: string;
  inboxDir: string;
  webviewDir: string;
  dbPath: string;
  configPath: string;
  pointerPath: string;
  assetsDir: string;
}

const DEFAULT_CONFIG = (dataDir: string): AppConfig => ({
  port: 37891,
  dataDir,
  easyScholarKey: '',
  openAlexApiKey: '',
  userEmail: '',
  semanticScholarKey: '',
  campusProxyPrefix: '',
  paidProviders: [],
  mcpBridges: [],
  translate: {
    provider: 'free',
    apiKey: '',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    targetLang: 'zh-CN',
  },
  bibSyncTarget: '',
  autoSyncBib: false,
  renameTemplate: '[{year}]{if_tag} {first_author} - {short_title}',
  defaultSources: ['pubmed', 'openalex', 'arxiv'],
});

export function resolveDataDir(appRoot: string): string {
  const pointerPath = path.join(appRoot, 'easy2paper.root.json');
  if (fs.existsSync(pointerPath)) {
    try {
      const ptr = JSON.parse(fs.readFileSync(pointerPath, 'utf-8')) as { dataDir?: string };
      if (ptr.dataDir && typeof ptr.dataDir === 'string' && ptr.dataDir.trim()) {
        return path.resolve(ptr.dataDir.trim());
      }
    } catch {
      // Fallback to default ./data inside appRoot
    }
  }
  return path.join(appRoot, 'data');
}

export function getPaths(appRootOverride?: string): RuntimePaths {
  const appRoot = appRootOverride ? path.resolve(appRootOverride) : getAppRoot();
  const packageRoot = getPackageRoot();
  const dataDir = resolveDataDir(appRoot);
  return {
    appRoot,
    packageRoot,
    dataDir,
    libraryDir: path.join(dataDir, 'library'),
    originalsDir: path.join(dataDir, 'originals'),
    annotationsDir: path.join(dataDir, 'annotations'),
    snippetsDir: path.join(dataDir, 'snippets'),
    exportsDir: path.join(dataDir, 'exports'),
    inboxDir: path.join(dataDir, 'inbox'),
    webviewDir: path.join(dataDir, 'webview'),
    dbPath: path.join(dataDir, 'e2p.sqlite'),
    configPath: path.join(dataDir, 'config.json'),
    pointerPath: path.join(appRoot, 'easy2paper.root.json'),
    assetsDir: path.join(packageRoot, 'assets'),
  };
}

export function ensureDataDirs(paths: RuntimePaths): void {
  const dirs = [
    paths.dataDir,
    paths.libraryDir,
    paths.originalsDir,
    paths.annotationsDir,
    paths.snippetsDir,
    paths.exportsDir,
    paths.inboxDir,
    paths.webviewDir,
  ];
  for (const d of dirs) {
    fs.mkdirSync(d, { recursive: true });
  }
}

export function loadConfig(paths: RuntimePaths = getPaths()): AppConfig {
  ensureDataDirs(paths);
  const defaults = DEFAULT_CONFIG(paths.dataDir);
  if (!fs.existsSync(paths.configPath)) {
    fs.writeFileSync(paths.configPath, JSON.stringify(defaults, null, 2), 'utf-8');
    return defaults;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(paths.configPath, 'utf-8')) as Partial<AppConfig>;
    return {
      ...defaults,
      ...raw,
      dataDir: paths.dataDir,
      translate: {
        ...defaults.translate,
        ...(raw.translate || {}),
      },
      paidProviders: Array.isArray(raw.paidProviders) ? raw.paidProviders : [],
      mcpBridges: Array.isArray(raw.mcpBridges) ? raw.mcpBridges : [],
      defaultSources:
        Array.isArray(raw.defaultSources) && raw.defaultSources.length > 0
          ? raw.defaultSources
          : defaults.defaultSources,
    };
  } catch {
    return defaults;
  }
}

export function saveConfig(patch: Partial<AppConfig>, paths: RuntimePaths = getPaths()): AppConfig {
  const current = loadConfig(paths);
  const next: AppConfig = {
    ...current,
    ...patch,
    dataDir: paths.dataDir,
    translate: {
      ...current.translate,
      ...(patch.translate || {}),
    },
  };
  ensureDataDirs(paths);
  fs.writeFileSync(paths.configPath, JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

export function migrateDataDir(newDataDir: string, paths: RuntimePaths = getPaths()): RuntimePaths {
  const target = path.resolve(newDataDir);
  if (target === path.resolve(paths.dataDir)) {
    return paths;
  }
  fs.mkdirSync(target, { recursive: true });
  // Copy existing data directory recursively (skipping locked webview cache if needed)
  fs.cpSync(paths.dataDir, target, {
    recursive: true,
    force: true,
    filter: (src) => {
      const rel = path.relative(paths.dataDir, src);
      return !rel.startsWith('webview');
    },
  });
  const cfgPath = path.join(target, 'config.json');
  if (fs.existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Partial<AppConfig>;
      cfg.dataDir = target;
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf-8');
    } catch {
      // ignore
    }
  }
  fs.writeFileSync(
    paths.pointerPath,
    JSON.stringify({ dataDir: target, updatedAt: new Date().toISOString() }, null, 2),
    'utf-8'
  );
  return getPaths(paths.appRoot);
}

export function isPathInside(child: string, parent: string): boolean {
  const resolvedParent = path.resolve(parent);
  const resolvedChild = path.resolve(child);
  const rel = path.relative(resolvedParent, resolvedChild);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function sanitizeFilename(name: string, maxLen = 110): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
  if (!cleaned) return 'untitled';
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

export function normalizeRelPath(rel: string): string {
  return rel
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s && s !== '.' && s !== '..')
    .join('/');
}
