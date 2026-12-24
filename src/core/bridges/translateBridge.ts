import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AppConfig, PaperRecord } from '../types.js';

const execFileAsync = promisify(execFile);

export async function translateText(
  text: string,
  config: AppConfig,
  targetLang?: string
): Promise<{ translated: string; provider: string; sourceLang?: string }> {
  const clean = text.trim();
  if (!clean) return { translated: '', provider: 'none' };
  const to = targetLang || config.translate.targetLang || 'zh-CN';

  // 1. OpenAI-compatible LLM provider
  if (config.translate.provider === 'openai' && config.translate.apiKey) {
    const base = (config.translate.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const resp = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.translate.apiKey}`,
      },
      body: JSON.stringify({
        model: config.translate.model || 'gpt-4o-mini',
        messages: [
          {
            role: 'system',
            content: `You are an expert biomedical/academic translator. Translate the user text accurately into ${to}. Preserve technical terms, formulas, and numbers. Output only the translation.`,
          },
          { role: 'user', content: clean },
        ],
        temperature: 0.1,
      }),
      signal: AbortSignal.timeout(25000),
    });
    if (resp.ok) {
      const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const out = json.choices?.[0]?.message?.content?.trim() || '';
      if (out) return { translated: out, provider: 'openai' };
    }
  }

  // 2. DeepL provider
  if (config.translate.provider === 'deepl' && config.translate.apiKey) {
    const isFree = config.translate.apiKey.endsWith(':fx');
    const endpoint = isFree ? 'https://api-free.deepl.com/v2/translate' : 'https://api.deepl.com/v2/translate';
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `DeepL-Auth-Key ${config.translate.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: [clean], target_lang: to.toUpperCase().startsWith('ZH') ? 'ZH' : to.toUpperCase() }),
      signal: AbortSignal.timeout(15000),
    });
    if (resp.ok) {
      const json = (await resp.json()) as { translations?: Array<{ text: string; detected_source_language?: string }> };
      const t = json.translations?.[0];
      if (t?.text) return { translated: t.text, provider: 'deepl', sourceLang: t.detected_source_language };
    }
  }

  // 3. Free zero-config fallback: Google Translate GTX endpoint
  try {
    const u = new URL('https://translate.googleapis.com/translate_a/single');
    u.searchParams.set('client', 'gtx');
    u.searchParams.set('sl', 'auto');
    u.searchParams.set('tl', to);
    u.searchParams.set('dt', 't');
    u.searchParams.set('q', clean.slice(0, 4000));
    const resp = await fetch(u, { signal: AbortSignal.timeout(10000) });
    if (resp.ok) {
      const data = (await resp.json()) as [Array<[string, string]>, unknown, string];
      const translated = (data[0] || []).map((seg) => seg[0]).join('');
      if (translated) return { translated, provider: 'google-free', sourceLang: data[2] };
    }
  } catch {
    // fall through to MyMemory
  }

  // 4. Secondary free fallback: MyMemory
  try {
    const langPair = to.toLowerCase().startsWith('zh') ? 'en|zh-CN' : 'zh-CN|en';
    const u = new URL('https://api.mymemory.translated.net/get');
    u.searchParams.set('q', clean.slice(0, 500));
    u.searchParams.set('langpair', langPair);
    const resp = await fetch(u, { signal: AbortSignal.timeout(10000) });
    if (resp.ok) {
      const data = (await resp.json()) as { responseData?: { translatedText?: string } };
      const out = data.responseData?.translatedText || '';
      if (out) return { translated: out, provider: 'mymemory-free' };
    }
  } catch {
    // fall through
  }

  throw new Error('翻译服务暂时不可用，请在设置中检查网络或配置 API Key');
}

export async function ocrImageBase64Windows(pngBase64: string): Promise<string> {
  if (process.platform !== 'win32') {
    throw new Error('Built-in WinRT OCR is only available on Windows');
  }
  const cleanB64 = pngBase64.replace(/^data:image\/\w+;base64,/, '');
  const tmpFile = path.join(os.tmpdir(), `e2p_ocr_${Date.now()}_${Math.random().toString(36).slice(2)}.png`);
  fs.writeFileSync(tmpFile, Buffer.from(cleanB64, 'base64'));
  try {
    const psScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync('${tmpFile.replace(/'/g, "''")}')) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US')) }
$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
Write-Output $result.Text
`;
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      timeout: 20000,
      encoding: 'utf-8',
    });
    return stdout.trim();
  } finally {
    try {
      fs.rmSync(tmpFile, { force: true });
    } catch {
      // ignore
    }
  }
}

export async function runPdf2zhBridge(
  paper: PaperRecord,
  originalPdfPath: string,
  annotationsDir: string
): Promise<{ available: boolean; bilingualPath?: string; message: string; installHint?: string }> {
  const outName = `${paper.id}_bilingual.pdf`;
  const existingOut = path.join(annotationsDir, outName);
  if (fs.existsSync(existingOut)) {
    return { available: true, bilingualPath: existingOut, message: '已加载缓存的 PDF2zh 双语对照文件' };
  }

  // Check if pdf2zh CLI is available on PATH
  try {
    await execFileAsync('pdf2zh', ['--version'], { timeout: 5000 });
  } catch {
    return {
      available: false,
      message: '本机尚未安装开源 PDFMathTranslate (pdf2zh) 整页公式排版双语引擎',
      installHint: '运行命令即可一键挂载：uv tool install pdf2zh',
    };
  }

  await execFileAsync('pdf2zh', [originalPdfPath, '-o', annotationsDir, '-li', 'en', '-lo', 'zh'], {
    timeout: 180000,
  });

  // pdf2zh writes <basename>-dual.pdf into output dir
  const base = path.basename(originalPdfPath, path.extname(originalPdfPath));
  const dualCandidate = path.join(annotationsDir, `${base}-dual.pdf`);
  if (fs.existsSync(dualCandidate)) {
    fs.renameSync(dualCandidate, existingOut);
    return { available: true, bilingualPath: existingOut, message: '已生成保留公式与双栏排版的双语对照 PDF' };
  }
  return { available: true, message: 'pdf2zh 已执行完成，但未检测到 dual PDF 输出文件' };
}
