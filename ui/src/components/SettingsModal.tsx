import { useEffect, useState } from 'react';
import { FolderOpen, Loader2, Save, X } from 'lucide-react';
import { api } from '../api';
import type { AppConfig } from '../types';

export function SettingsModal({
  open,
  onClose,
  notify,
  onDataChanged,
}: {
  open: boolean;
  onClose: () => void;
  notify: (msg: string) => void;
  onDataChanged: () => void;
}) {
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [newDataDir, setNewDataDir] = useState('');
  const [saving, setSaving] = useState(false);
  const [migrating, setMigrating] = useState(false);

  useEffect(() => {
    if (!open) return;
    api.getConfig().then((res) => {
      setCfg(res.config);
      setNewDataDir(res.config.dataDir);
    });
  }, [open]);

  if (!open || !cfg) return null;

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updateConfig(cfg);
      notify('设置已保存至本地 config.json');
      onClose();
    } catch (err) {
      notify(`保存失败: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleMigrate = async () => {
    if (!newDataDir.trim() || newDataDir.trim() === cfg.dataDir) return;
    setMigrating(true);
    try {
      const res = await api.migrateData(newDataDir.trim());
      setCfg(res.config);
      notify(`数据目录已迁移至: ${res.dataDir}`);
      onDataChanged();
    } catch (err) {
      notify(`迁移失败: ${(err as Error).message}`);
    } finally {
      setMigrating(false);
    }
  };

  const handleSyncBib = async () => {
    try {
      await api.updateConfig(cfg);
      const res = await api.syncBib(cfg.bibSyncTarget);
      notify(`已同步 ${res.count} 篇文献至 ${res.targetPath || res.primaryPath}`);
    } catch (err) {
      notify(`同步失败: ${(err as Error).message}`);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-700">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">系统与桥接设置</h2>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs">
          {/* Portable Data Dir */}
          <section className="space-y-2">
            <div className="font-semibold text-slate-800 dark:text-slate-200">便携数据仓目录（默认锁在软件文件夹内部）</div>
            <div className="flex gap-2">
              <input
                value={newDataDir}
                onChange={(e) => setNewDataDir(e.target.value)}
                className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 dark:border-slate-600 dark:bg-slate-800"
              />
              <button
                onClick={handleMigrate}
                disabled={migrating}
                className="badge-nowrap inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 hover:bg-slate-50 dark:border-slate-600 dark:hover:bg-slate-800"
              >
                {migrating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderOpen className="h-3.5 w-3.5" />}
                迁移目录
              </button>
            </div>
          </section>

          {/* WMU / VS Code Thesis Bridge */}
          <section className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="font-semibold text-slate-800 dark:text-slate-200">VS Code 论文模板桥接（温医大 Typst / LaTeX ref.bib 自动同步）</div>
            <div className="flex gap-2">
              <input
                value={cfg.bibSyncTarget}
                onChange={(e) => setCfg({ ...cfg, bibSyncTarget: e.target.value })}
                placeholder="例：D:\本科学位论文\温医大-本科毕业论文格式软件-20260703\温医大-可正常运行\references\ref.bib"
                className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 dark:border-slate-600 dark:bg-slate-800"
              />
              <button
                onClick={handleSyncBib}
                className="badge-nowrap rounded-lg bg-emerald-600 px-3 py-1.5 text-white hover:bg-emerald-700"
              >
                立即同步
              </button>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={cfg.autoSyncBib}
                onChange={(e) => setCfg({ ...cfg, autoSyncBib: e.target.checked })}
              />
              入库 / 修改 / 删除文献时自动镜像写入 ref.bib（含 language = zh-CN / en-US）
            </label>
          </section>

          {/* Academic Ranks & Keys */}
          <section className="space-y-2.5 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="font-semibold text-slate-800 dark:text-slate-200">影响因子 / 免费学术接口 Key（可选，留空即用内置离线库与免费源）</div>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-slate-500">easyScholar SecretKey（查全量中科院分区）</span>
                <input
                  value={cfg.easyScholarKey}
                  onChange={(e) => setCfg({ ...cfg, easyScholarKey: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 dark:border-slate-600 dark:bg-slate-800"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">Unpaywall / OpenAlex 联系邮箱</span>
                <input
                  value={cfg.userEmail}
                  onChange={(e) => setCfg({ ...cfg, userEmail: e.target.value })}
                  placeholder="yourname@school.edu.cn"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 dark:border-slate-600 dark:bg-slate-800"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">OpenAlex API Key</span>
                <input
                  value={cfg.openAlexApiKey}
                  onChange={(e) => setCfg({ ...cfg, openAlexApiKey: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 dark:border-slate-600 dark:bg-slate-800"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">校园网代理前缀（付费文献直跳用）</span>
                <input
                  value={cfg.campusProxyPrefix}
                  onChange={(e) => setCfg({ ...cfg, campusProxyPrefix: e.target.value })}
                  placeholder="https://ezproxy.example.edu/login?url="
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 dark:border-slate-600 dark:bg-slate-800"
                />
              </label>
            </div>
          </section>

          {/* Browser Connector Extension */}
          <section className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="font-semibold text-slate-800 dark:text-slate-200">Chrome / Edge 浏览器捕获扩展（类 Zotero Connector）</div>
            <p className="leading-relaxed text-slate-600 dark:text-slate-400">
              针对启用了 Cloudflare 验证或校园网登录墙的免费/订阅论文，打开 <code className="rounded bg-slate-100 px-1 dark:bg-slate-800">edge://extensions</code> 或 <code className="rounded bg-slate-100 px-1 dark:bg-slate-800">chrome://extensions</code> → 开启「开发者模式」→ 「加载解压缩的扩展」选择软件目录下的 <code className="rounded bg-slate-100 px-1 dark:bg-slate-800">browser-extension</code> 文件夹即可一键捕获入库。
            </p>
          </section>

          {/* Translation */}
          <section className="space-y-2.5 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="font-semibold text-slate-800 dark:text-slate-200">翻译引擎（默认免费直连，可升级 OpenAI / DeepL）</div>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-slate-500">服务商</span>
                <select
                  value={cfg.translate.provider}
                  onChange={(e) =>
                    setCfg({
                      ...cfg,
                      translate: { ...cfg.translate, provider: e.target.value as AppConfig['translate']['provider'] },
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-600 dark:bg-slate-800"
                >
                  <option value="free">免费直连（零配置）</option>
                  <option value="openai">OpenAI 兼容 LLM</option>
                  <option value="deepl">DeepL API</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">API Key（免费模式留空）</span>
                <input
                  type="password"
                  value={cfg.translate.apiKey}
                  onChange={(e) => setCfg({ ...cfg, translate: { ...cfg.translate, apiKey: e.target.value } })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 dark:border-slate-600 dark:bg-slate-800"
                />
              </label>
              {cfg.translate.provider === 'openai' && (
                <>
                  <label className="space-y-1">
                    <span className="text-slate-500">Base URL</span>
                    <input
                      value={cfg.translate.baseUrl}
                      onChange={(e) => setCfg({ ...cfg, translate: { ...cfg.translate, baseUrl: e.target.value } })}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 dark:border-slate-600 dark:bg-slate-800"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-500">模型名</span>
                    <input
                      value={cfg.translate.model}
                      onChange={(e) => setCfg({ ...cfg, translate: { ...cfg.translate, model: e.target.value } })}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 dark:border-slate-600 dark:bg-slate-800"
                    />
                  </label>
                </>
              )}
            </div>
          </section>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-700">
          <button
            onClick={onClose}
            className="badge-nowrap rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300"
          >
            取消
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="badge-nowrap inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            保存设置
          </button>
        </div>
      </div>
    </div>
  );
}
