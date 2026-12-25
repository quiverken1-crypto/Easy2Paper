const API_BASE = 'http://127.0.0.1:37891';

const infoEl = document.getElementById('info');
const sendBtn = document.getElementById('sendBtn');
const statusEl = document.getElementById('status');

let detected = { url: '', title: '', doi: '', pdfUrl: '', isPdfTab: false };

function setStatus(msg, cls = '') {
  statusEl.className = cls;
  statusEl.textContent = msg;
}

async function inspectActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id || !tab.url) {
      infoEl.textContent = '无法读取当前标签页。';
      return;
    }
    const url = tab.url;
    const isPdfTab = /\.pdf(\?|$|#)/i.test(url) || /article-pdf\//i.test(url);
    detected = { url, title: tab.title || '', doi: '', pdfUrl: isPdfTab ? url : '', isPdfTab };

    if (/^https?:\/\//i.test(url) && !isPdfTab) {
      try {
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            const meta = (name) =>
              document.querySelector(`meta[name="${name}"]`)?.getAttribute('content')?.trim() ||
              document.querySelector(`meta[property="${name}"]`)?.getAttribute('content')?.trim() ||
              '';
            const pdfHref =
              meta('citation_pdf_url') ||
              meta('bepress_citation_pdf_url') ||
              document.querySelector('a[href*=".pdf"], a[href*="article-pdf"]')?.getAttribute('href') ||
              '';
            const resolvedPdf = pdfHref ? new URL(pdfHref, location.href).toString() : '';
            const doiMeta = meta('citation_doi') || meta('dc.identifier') || meta('DOI') || '';
            const doiMatch = (doiMeta + ' ' + location.href).match(/\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b/i);
            return {
              title: meta('citation_title') || meta('og:title') || document.title || '',
              doi: doiMatch ? doiMatch[1].replace(/[.,;)\]]+$/, '').toLowerCase() : '',
              pdfUrl: resolvedPdf,
            };
          },
        });
        if (result) {
          detected.title = result.title || detected.title;
          detected.doi = result.doi || '';
          detected.pdfUrl = result.pdfUrl || detected.pdfUrl;
        }
      } catch {
        // Fallback to tab URL only
      }
    }

    infoEl.innerHTML =
      `<div><strong>${escapeHtml((detected.title || '未命名文献').slice(0, 90))}</strong></div>` +
      (detected.doi ? `<div class="label">DOI: ${escapeHtml(detected.doi)}</div>` : '') +
      (detected.pdfUrl
        ? `<div class="label" style="color:#059669">已探测到 PDF 直链（将使用当前浏览器登录态抓取）</div>`
        : `<div class="label">将发送链接由 Easy2Paper 多源瀑布流获取</div>`);
    sendBtn.disabled = false;
  } catch (err) {
    infoEl.textContent = '识别失败: ' + err.message;
  }
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function fetchPdfBlobInTab(tabId, pdfUrl) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [pdfUrl],
      func: async (u) => {
        try {
          const r = await fetch(u, { credentials: 'include' });
          if (!r.ok) return { error: 'HTTP ' + r.status };
          const buf = await r.arrayBuffer();
          const bytes = new Uint8Array(buf);
          if (bytes.length < 100 || String.fromCharCode(...bytes.slice(0, 5)) !== '%PDF-') {
            return { error: '响应不是有效 PDF（可能需点击页面验证或登录）' };
          }
          // Convert to base64 chunked to avoid stack overflow
          let binary = '';
          const chunk = 0x8000;
          for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
          }
          return { b64: btoa(binary) };
        } catch (e) {
          return { error: e.message };
        }
      },
    });
    return result;
  } catch (e) {
    return { error: e.message };
  }
}

sendBtn.addEventListener('click', async () => {
  sendBtn.disabled = true;
  setStatus('正在检查本地 Easy2Paper 服务...');
  try {
    const health = await fetch(`${API_BASE}/api/health`).then((r) => r.json());
    if (!health?.ok) throw new Error('Easy2Paper 未启动');

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    let pdfBase64 = '';
    if (detected.pdfUrl && tab?.id) {
      setStatus('正在利用当前浏览器权限下载 PDF...');
      const dl = await fetchPdfBlobInTab(tab.id, detected.pdfUrl);
      if (dl?.b64) pdfBase64 = dl.b64;
      else if (dl?.error) setStatus('浏览器直抓 PDF 提示: ' + dl.error + '，改为发送元数据...');
    }

    setStatus('正在写入 Easy2Paper 文库...');
    const resp = await fetch(`${API_BASE}/api/papers/browser-ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: detected.url,
        doi: detected.doi,
        title: detected.title,
        pdfBase64,
      }),
    });
    const out = await resp.json();
    if (!resp.ok) throw new Error(out.error || '写入失败');
    const p = out.paper;
    const rankStr = p?.impact_factor != null ? ` · IF ${p.impact_factor}` : '';
    setStatus(
      `${out.upgraded ? '已为现有条目补齐 PDF' : pdfBase64 ? '已捕获 PDF 入库' : '已发送入库'}！\n@${p.cite_key}${rankStr}`,
      'ok'
    );
  } catch (err) {
    setStatus(`失败: ${err.message}\n请确认 Easy2Paper.exe 正在运行。`, 'err');
  } finally {
    sendBtn.disabled = false;
  }
});

inspectActiveTab();
