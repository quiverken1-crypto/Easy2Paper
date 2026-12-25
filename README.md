# Easy2Paper

**便携式开源文献桥接、真物理文件夹管理、阅读批注与 CLI 工作台。**

不重复造底层轮子，只做**能力桥接层 + 符合直觉的真电脑文件夹管理 + 高可视化交互工作台**，并原生打通 **VS Code + Typst / LaTeX（含温州医科大学预防医学本科毕业论文 `ref.bib` 与 `@引用键` 格式）**。

---

## 核心特性（Phase 1 已完整跑通）

- **单文件夹全自包含便携存储**：所有数据库、PDF 工作文件、只读原件副本、批注 JSON、截取片段、`ref.bib` 导出及 WebView2 缓存默认全部锁在 `./data/` 目录内；可在设置或 `e2p config migrate-data` 一键迁移。
- **免费优先的跨源聚合检索与链接嗅探**：
  - 并发检索 `PubMed / EuropePMC`（生物医学优先）、`OpenAlex`、`Semantic Scholar`、`arXiv` 并自动按 DOI / PMID / 标题去重；
  - 粘贴任意链接 / DOI / PMID / PMCID / arXiv ID 自动分级获取：① **免费 OA** 直下 PDF 并检验 `%PDF-`；② **网页免费可读** 自动保存离线阅读快照并保留原网页入口；③ **收费闭源** 收藏元数据/分区标签与官方直达链接，预留校园网代理前缀与付费 API / MCP 桥接口。
- **影响因子与分区自动打标**：内置离线医学/公共卫生/SCI/中文核心（北大核心、CSCD）分级种子库，入库自动标记 **IF、5年 IF、JCR Q1–Q4、中科院分区/Top**；填入免费 `easyScholar` SecretKey 可联网实时查全库。
- **100% 符合正常电脑直觉的真文件夹管理**：
  - `data/library/` 就是硬盘真实文件夹，与软件界面通过 `chokidar` 双向实时同步；
  - 支持 **鼠标空白处拉框多选（框选）**、`Ctrl/Shift` 多选、**拖拽文献或文件夹换位/移入**、`F2` 原地重命名、`Ctrl+C / Ctrl+X / Ctrl+V` 复制剪切粘贴、`Delete` 删除、星标、已读标记、分区/IF 极速筛选。
- **内置多格式阅读器与无损批注保护**：
  - 基于 Mozilla `PDF.js` 离线内置 Worker，支持 PDF、HTML 网页快照、Markdown/文本与图片直接阅读；
  - **高光、画笔、批注、贴图、链接** 实时保存至独立 `data/annotations/<id>.json`；**`data/originals/` 只读原件副本 SHA-256 永不污染**，支持一键导出带痕迹 PDF 副本；
  - **框选截图/摘录** 自动调用 Windows 内置离线 WinRT OCR 并翻译；预留 **`PDFMathTranslate (pdf2zh)`** 整页公式排版双语对照桥接。
- **父子引文链网**：选中任意文献可可视化展开 **父文献（References 它引了谁）** 与 **子文献（Cited By 谁引了它）**，支持一键获取入库。
- **温医大 Typst & VS Code 论文模板无缝桥接**：
  - 自动生成英文 `@firstauthor_keyword_year` 与中文 `@作者年份_期刊` 引用键及 `GB/T 7714-2015`、`BibTeX`、`APA`、`AMA`；
  - 自动注入 `language = {en-US}` / `{zh-CN}` 完美兼容 `bilingual-bibliography.typ` 与 `gb-t-7714-2015-numeric1.csl`。

---

## 快速启动

### 1. 桌面端
直接双击 **`Easy2Paper.exe`**（或 **`启动Easy2Paper.bat`**）。

### 2. 全功能内置 CLI（`e2p`）
支持 `--json` 输出，方便 VS Code 扩展或 AI Agent 直连调用：

```powershell
# 跨源免费检索
.\e2p.cmd search "systemic immune-inflammation index cardiovascular" --source pubmed,openalex --oa-only

# 粘贴链接 / DOI / PMID 自动获取入库
.\e2p.cmd fetch "10.4258/hir.2022.28.3.188" --folder "队列研究/参考"

# 列出与管理真文件夹及文献
.\e2p.cmd ls --starred
.\e2p.cmd folder create "流行病学"
.\e2p.cmd paper mv <id> "流行病学"

# 输出温医大 Typst / 国标 GB/T 7714-2015 / BibTeX 引用
.\e2p.cmd cite <id> --style gbt7714

# 展开父子引文链网
.\e2p.cmd graph <id>

# 一键关联学校 VS Code Typst/LaTeX 论文目录并实时同步 ref.bib
.\e2p.cmd vscode link-thesis "D:\本科学位论文\温医大-本科毕业论文格式软件-20260703\温医大-可正常运行"
```

### 3. 一键全量构建
```powershell
.\build.ps1
```

## 可选外部增强挂载
- **浏览器一键捕获扩展（类 Zotero Connector）**：针对启用了 Cloudflare 验证或校园网登录墙的免费/订阅 PDF，打开 `edge://extensions` 或 `chrome://extensions` → 开启「开发者模式」→ 加载解压缩的扩展 → 选择本目录下的 `browser-extension` 文件夹。也可直接在 `Easy2Paper.exe` 内点击「内置浏览器捕获下载 PDF」，下载完成后会自动落入 `data/inbox/` 并秒级入库。
- **整页保留公式双语对照**：`uv tool install pdf2zh`（安装后阅读器内「整页对照(PDF2zh)」按钮自动激活）。
- **全量中科院分区**：在左下角「设置」中填入 `easyScholar` SecretKey。

## 目录结构
```text
Easy2Paper/
├── assets/          # 温医大 GB/T 7714 CSL 与离线期刊分级种子库
├── src/
│   ├── core/        # config / db (node:sqlite FTS5) / storage (真文件夹 + 原件保护)
│   ├── core/bridges/# search / fetch / rank / cite / graph / translate / pdfExport
│   ├── server/      # 127.0.0.1 本地统一 REST API & SSE 文件监听推送
│   └── cli/         # 全功能 e2p CLI
├── ui/              # React 19 + Vite + Tailwind + PDF.js 高可视桌面工作台
├── shell-rs/        # Rust tao + wry 便携 WebView2 桌面壳
└── data/            # 全部用户数据自包含在此目录（Git 自动忽略）
```
