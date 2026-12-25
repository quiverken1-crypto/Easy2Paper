import * as cheerio from 'cheerio';
import { sanitizeFilename } from '../config.js';
import type { PaperDB } from '../db.js';
import type { LibraryStorage } from '../storage.js';
import type { AppConfig, FetchOutcome, PaperRecord } from '../types.js';
import { lookupJournalRank } from './rankBridge.js';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface ParsedInput {
  doi: string;
  pmid: string;
  pmcid: string;
  arxivId: string;
  url: string;
}

export function parseIdentifierOrUrl(input: string): ParsedInput {
  const s = input.trim();
  const out: ParsedInput = { doi: '', pmid: '', pmcid: '', arxivId: '', url: '' };

  if (/^https?:\/\//i.test(s)) {
    out.url = s;
  }

  const doiMatch = s.match(/\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b/i);
  if (doiMatch) out.doi = doiMatch[1].replace(/[.,;)\]]+$/, '').toLowerCase();

  const pmcMatch = s.match(/\b(PMC\d{4,})\b/i);
  if (pmcMatch) out.pmcid = pmcMatch[1].toUpperCase();

  const pmidUrlMatch = s.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)/i);
  const pmidPrefixMatch = s.match(/^pmid:\s*(\d+)$/i);
  const pureDigits = /^\d{6,9}$/.test(s) ? s : '';
  if (pmidUrlMatch) out.pmid = pmidUrlMatch[1];
  else if (pmidPrefixMatch) out.pmid = pmidPrefixMatch[1];
  else if (pureDigits) out.pmid = pureDigits;

  const arxivMatch = s.match(/(?:arxiv\.org\/(?:abs|pdf)\/|^arxiv:\s*)(\d{4}\.\d{4,5}(?:v\d+)?)/i);
  if (arxivMatch) out.arxivId = arxivMatch[1].replace(/v\d+$/, '');

  return out;
}

interface MetaDraft {
  title: string;
  authors: string[];
  year: number | null;
  journal: string;
  volume: string;
  issue: string;
  pages: string;
  issn: string;
  doi: string;
  pmid: string;
  pmcid: string;
  arxiv_id: string;
  openalex_id: string;
  url: string;
  pdf_url: string;
  abstract: string;
}

async function fetchMetadataFromOpenAlex(parsed: ParsedInput, config: AppConfig): Promise<Partial<MetaDraft> | null> {
  try {
    let endpoint = '';
    if (parsed.doi) endpoint = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(parsed.doi)}`;
    else if (parsed.pmid) endpoint = `https://api.openalex.org/works/pmid:${parsed.pmid}`;
    else if (parsed.pmcid) endpoint = `https://api.openalex.org/works/pmcid:${parsed.pmcid}`;
    else return null;

    const u = new URL(endpoint);
    if (config.userEmail) u.searchParams.set('mailto', config.userEmail);
    if (config.openAlexApiKey) u.searchParams.set('api_key', config.openAlexApiKey);

    const resp = await fetch(u, { headers: { 'User-Agent': BROWSER_UA }, signal: AbortSignal.timeout(10000) });
    if (!resp.ok) return null;
    const it = (await resp.json()) as Record<string, unknown>;
    const ids = (it.ids as Record<string, string> | undefined) || {};
    const loc = (it.best_oa_location as Record<string, unknown> | null) || null;
    const primary = (it.primary_location as Record<string, unknown> | null) || null;
    const src = ((primary?.source || loc?.source) as Record<string, unknown> | undefined) || {};
    const biblio = (it.biblio as Record<string, string> | undefined) || {};
    const authorships = (it.authorships as Array<{ author?: { display_name?: string } }>) || [];
    const inv = it.abstract_inverted_index as Record<string, number[]> | undefined;
    let abstract = '';
    if (inv) {
      const pairs: Array<[number, string]> = [];
      for (const [w, posArr] of Object.entries(inv)) for (const p of posArr) pairs.push([p, w]);
      pairs.sort((a, b) => a[0] - b[0]);
      abstract = pairs.map((p) => p[1]).join(' ');
    }
    return {
      title: String(it.title || it.display_name || '').trim(),
      authors: authorships.map((a) => a.author?.display_name || '').filter(Boolean),
      year: it.publication_year ? Number(it.publication_year) : null,
      journal: String(src.display_name || ''),
      volume: String(biblio.volume || ''),
      issue: String(biblio.issue || ''),
      pages: biblio.first_page && biblio.last_page ? `${biblio.first_page}-${biblio.last_page}` : biblio.first_page || '',
      issn: Array.isArray(src.issn) ? String(src.issn[0] || '') : String(src.issn_l || ''),
      doi: String(it.doi || parsed.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').toLowerCase(),
      pmid: ids.pmid ? ids.pmid.replace(/^https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\//i, '').replace(/\/$/, '') : parsed.pmid,
      pmcid: ids.pmcid ? ids.pmcid.replace(/^https?:\/\/www\.ncbi\.nlm\.nih\.gov\/pmc\/articles\//i, '').replace(/\/$/, '') : parsed.pmcid,
      openalex_id: String(it.id || '').replace('https://openalex.org/', ''),
      url: String(loc?.landing_page_url || primary?.landing_page_url || parsed.url || ''),
      pdf_url: String(loc?.pdf_url || ''),
      abstract,
    };
  } catch {
    return null;
  }
}

async function fetchMetadataFromEuropePMC(parsed: ParsedInput): Promise<Partial<MetaDraft> | null> {
  try {
    const q = parsed.pmcid
      ? `PMCID:${parsed.pmcid}`
      : parsed.pmid
      ? `EXT_ID:${parsed.pmid}`
      : parsed.doi
      ? `DOI:"${parsed.doi}"`
      : '';
    if (!q) return null;
    const url = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
    url.searchParams.set('query', q);
    url.searchParams.set('format', 'json');
    url.searchParams.set('resultType', 'core');
    url.searchParams.set('pageSize', '1');
    const resp = await fetch(url, { headers: { 'User-Agent': BROWSER_UA }, signal: AbortSignal.timeout(10000) });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { resultList?: { result?: Array<Record<string, unknown>> } };
    const it = data.resultList?.result?.[0];
    if (!it) return null;
    const pmcid = String(it.pmcid || parsed.pmcid || '');
    const journalInfo = (it.journalInfo as Record<string, unknown> | undefined) || {};
    const journalObj = (journalInfo.journal as Record<string, unknown> | undefined) || {};
    const urls = ((it.fullTextUrlList as { fullTextUrl?: Array<{ documentStyle?: string; availabilityCode?: string; url?: string }> })?.fullTextUrl || []);
    const oaPdf = urls.find((u) => u.documentStyle === 'pdf' && (u.availabilityCode === 'OA' || u.availabilityCode === 'F'))?.url || '';
    const pdf_url =
      oaPdf || (pmcid && String(it.isOpenAccess || '').toUpperCase() === 'Y'
        ? `https://europepmc.org/backend/ptpmcrender.fcgi?accid=${pmcid}&blobtype=pdf`
        : '');
    const authorStr = String(it.authorString || '');
    return {
      title: String(it.title || '').replace(/<[^>]+>/g, '').replace(/\.$/, '').trim(),
      authors: authorStr ? authorStr.split(/,\s*/).map((a) => a.replace(/\.$/, '').trim()).filter(Boolean) : [],
      year: it.pubYear ? Number(it.pubYear) : null,
      journal: String(it.journalTitle || journalObj.title || ''),
      volume: String(it.journalVolume || ''),
      issue: String(journalInfo.issue || ''),
      pages: String(it.pageInfo || ''),
      issn: String(journalObj.issn || ''),
      doi: String(it.doi || parsed.doi).toLowerCase(),
      pmid: String(it.pmid || parsed.pmid),
      pmcid,
      url: pmcid ? `https://europepmc.org/article/PMC/${pmcid}` : parsed.url,
      pdf_url,
      abstract: String(it.abstractText || '').replace(/<[^>]+>/g, '').trim(),
    };
  } catch {
    return null;
  }
}

async function fetchMetadataFromCrossref(doi: string): Promise<Partial<MetaDraft> | null> {
  try {
    const resp = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as { message?: Record<string, unknown> };
    const m = json.message;
    if (!m) return null;
    const titles = m.title as string[] | undefined;
    const containers = m['container-title'] as string[] | undefined;
    const authorsRaw = (m.author as Array<{ given?: string; family?: string }>) || [];
    const issns = m.ISSN as string[] | undefined;
    const issued = (m.issued as { 'date-parts'?: number[][] } | undefined)?.['date-parts']?.[0]?.[0];
    return {
      title: titles?.[0] || '',
      authors: authorsRaw.map((a) => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean),
      year: issued || null,
      journal: containers?.[0] || '',
      volume: String(m.volume || ''),
      issue: String(m.issue || ''),
      pages: String(m.page || ''),
      issn: issns?.[0] || '',
      doi: String(m.DOI || doi).toLowerCase(),
      url: String(m.URL || `https://doi.org/${doi}`),
      abstract: String(m.abstract || '').replace(/<[^>]+>/g, '').trim(),
    };
  } catch {
    return null;
  }
}

async function findUnpaywallPdf(doi: string, email: string): Promise<{ pdfUrl: string; landingUrl: string }> {
  if (!doi) return { pdfUrl: '', landingUrl: '' };
  try {
    const contact = email && email.trim() ? email.trim() : 'easy2paper-user@example.com';
    const resp = await fetch(
      `https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(contact)}`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!resp.ok) return { pdfUrl: '', landingUrl: '' };
    const json = (await resp.json()) as {
      best_oa_location?: { url_for_pdf?: string; url_for_landing_page?: string };
    };
    return {
      pdfUrl: json.best_oa_location?.url_for_pdf || '',
      landingUrl: json.best_oa_location?.url_for_landing_page || '',
    };
  } catch {
    return { pdfUrl: '', landingUrl: '' };
  }
}

async function tryDownloadPdf(url: string): Promise<Buffer | null> {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'application/pdf,application/octet-stream,*/*;q=0.8',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(25000),
    });
    if (!resp.ok) return null;
    const arr = await resp.arrayBuffer();
    const buf = Buffer.from(arr);
    // Strict PDF magic header check (%PDF-)
    if (buf.length > 1024 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
      return buf;
    }
    return null;
  } catch {
    return null;
  }
}

function buildReadableSnapshotHtml(meta: MetaDraft, bodyHtml: string, sourceUrl: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(meta.title)}</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; line-height: 1.75; color: #1e293b; max-width: 820px; margin: 0 auto; padding: 32px 24px 64px; background: #fff; }
  header { border-bottom: 1px solid #e2e8f0; padding-bottom: 16px; margin-bottom: 24px; }
  h1 { font-size: 1.55rem; line-height: 1.35; margin: 0 0 8px; }
  .meta { font-size: 0.9rem; color: #475569; margin: 4px 0; }
  .source-link { display: inline-block; margin-top: 8px; font-size: 0.85rem; color: #2563eb; text-decoration: none; }
  article img { max-width: 100%; height: auto; }
  article p { margin: 0 0 14px; }
</style>
</head>
<body>
  <header>
    <h1>${esc(meta.title)}</h1>
    <div class="meta">${esc(meta.authors.join(', '))}</div>
    <div class="meta">${esc([meta.journal, meta.year ? String(meta.year) : '', meta.doi ? `DOI: ${meta.doi}` : ''].filter(Boolean).join(' · '))}</div>
    ${sourceUrl ? `<a class="source-link" href="${esc(sourceUrl)}" target="_blank" rel="noreferrer">打开原始网页：${esc(sourceUrl)}</a>` : ''}
  </header>
  <article>${bodyHtml}</article>
</body>
</html>`;
}

async function sniffLandingPage(url: string): Promise<{
  pdfUrl: string;
  meta: Partial<MetaDraft>;
  snapshotHtml: string;
}> {
  const empty = { pdfUrl: '', meta: {}, snapshotHtml: '' };
  if (!url || !/^https?:\/\//i.test(url)) return empty;
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok) return empty;
    const ct = resp.headers.get('content-type') || '';
    if (!ct.includes('html')) return empty;
    const html = await resp.text();
    const $ = cheerio.load(html);
    const metaContent = (name: string) =>
      $(`meta[name="${name}"]`).attr('content')?.trim() ||
      $(`meta[property="${name}"]`).attr('content')?.trim() ||
      '';

    let pdfUrl = metaContent('citation_pdf_url') || metaContent('bepress_citation_pdf_url');
    if (pdfUrl && !/^https?:\/\//i.test(pdfUrl)) {
      pdfUrl = new URL(pdfUrl, resp.url).toString();
    }

    const authors: string[] = [];
    $('meta[name="citation_author"]').each((_, el) => {
      const a = $(el).attr('content')?.trim();
      if (a) authors.push(a);
    });

    const pubDate = metaContent('citation_publication_date') || metaContent('citation_date');
    const yearMatch = pubDate.match(/(19|20)\d{2}/);

    const parsedMeta: Partial<MetaDraft> = {
      title: metaContent('citation_title') || metaContent('og:title') || $('title').text().trim(),
      authors,
      journal: metaContent('citation_journal_title'),
      volume: metaContent('citation_volume'),
      issue: metaContent('citation_issue'),
      pages:
        metaContent('citation_firstpage') && metaContent('citation_lastpage')
          ? `${metaContent('citation_firstpage')}-${metaContent('citation_lastpage')}`
          : '',
      doi: metaContent('citation_doi').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').toLowerCase(),
      year: yearMatch ? Number(yearMatch[0]) : null,
      abstract: metaContent('description') || metaContent('og:description') || '',
      url: resp.url,
    };

    // Check if there is substantial readable article HTML body
    $('script, style, nav, footer, header, aside, noscript').remove();
    const articleEl = $('article').first().length ? $('article').first() : $('main').first().length ? $('main').first() : $('body');
    const plainTextLen = articleEl.text().replace(/\s+/g, ' ').trim().length;
    const isPaywall = /purchase pdf|buy this article|institutional login|subscribe to read|access through your institution/i.test(
      html
    );
    const snapshotHtml = plainTextLen > 1200 && !isPaywall ? articleEl.html() || '' : '';

    return { pdfUrl, meta: parsedMeta, snapshotHtml };
  } catch {
    return empty;
  }
}

export async function fetchPaperByInput(
  db: PaperDB,
  storage: LibraryStorage,
  config: AppConfig,
  rawInput: string,
  options: { folder?: string; hints?: Partial<MetaDraft> } = {}
): Promise<FetchOutcome> {
  const parsed = parseIdentifierOrUrl(rawInput);
  const folder = options.folder || '';

  // Deduplicate if already in library
  const existing = db.findPaperByIdentifier({
    doi: parsed.doi || options.hints?.doi,
    pmid: parsed.pmid || options.hints?.pmid,
    arxiv_id: parsed.arxivId || options.hints?.arxiv_id,
  });
  if (existing && (existing.file_rel || options.hints?.pdf_url === '')) {
    return {
      paper: existing,
      access_tier: existing.access_tier,
      downloaded: Boolean(existing.file_rel),
      message: `该文献已在文库中：${existing.cite_key}`,
      web_url: existing.url,
    };
  }

  // Merge metadata from hints + OpenAlex + EuropePMC + Crossref
  const draft: MetaDraft = {
    title: options.hints?.title || '',
    authors: options.hints?.authors || [],
    year: options.hints?.year ?? null,
    journal: options.hints?.journal || '',
    volume: options.hints?.volume || '',
    issue: options.hints?.issue || '',
    pages: options.hints?.pages || '',
    issn: options.hints?.issn || '',
    doi: parsed.doi || options.hints?.doi || '',
    pmid: parsed.pmid || options.hints?.pmid || '',
    pmcid: parsed.pmcid || options.hints?.pmcid || '',
    arxiv_id: parsed.arxivId || options.hints?.arxiv_id || '',
    openalex_id: options.hints?.openalex_id || '',
    url: options.hints?.url || parsed.url || '',
    pdf_url: options.hints?.pdf_url || '',
    abstract: options.hints?.abstract || '',
  };

  const mergeDraft = (src: Partial<MetaDraft> | null) => {
    if (!src) return;
    if (!draft.title && src.title) draft.title = src.title;
    if (draft.authors.length === 0 && src.authors?.length) draft.authors = src.authors;
    if (!draft.year && src.year) draft.year = src.year;
    if (!draft.journal && src.journal) draft.journal = src.journal;
    if (!draft.volume && src.volume) draft.volume = src.volume;
    if (!draft.issue && src.issue) draft.issue = src.issue;
    if (!draft.pages && src.pages) draft.pages = src.pages;
    if (!draft.issn && src.issn) draft.issn = src.issn;
    if (!draft.doi && src.doi) draft.doi = src.doi;
    if (!draft.pmid && src.pmid) draft.pmid = src.pmid;
    if (!draft.pmcid && src.pmcid) draft.pmcid = src.pmcid;
    if (!draft.openalex_id && src.openalex_id) draft.openalex_id = src.openalex_id;
    if (!draft.url && src.url) draft.url = src.url;
    if (!draft.pdf_url && src.pdf_url) draft.pdf_url = src.pdf_url;
    if (!draft.abstract && src.abstract) draft.abstract = src.abstract;
  };

  // Query authoritative academic metadata concurrently
  const [oaMeta, epmcMeta] = await Promise.all([
    fetchMetadataFromOpenAlex(parsed, config),
    fetchMetadataFromEuropePMC(parsed),
  ]);
  mergeDraft(oaMeta);
  mergeDraft(epmcMeta);

  if ((!draft.title || !draft.journal) && draft.doi) {
    mergeDraft(await fetchMetadataFromCrossref(draft.doi));
  }

  // arXiv direct PDF URL shortcut
  if (draft.arxiv_id && !draft.pdf_url) {
    draft.pdf_url = `https://arxiv.org/pdf/${draft.arxiv_id}.pdf`;
    if (!draft.url) draft.url = `https://arxiv.org/abs/${draft.arxiv_id}`;
    if (!draft.journal) draft.journal = 'arXiv';
  }

  // Gather candidate PDF URLs (free OA priority)
  const pdfCandidates: string[] = [];
  if (parsed.url && /\.pdf(\?|$)/i.test(parsed.url)) pdfCandidates.push(parsed.url);
  if (draft.pdf_url) pdfCandidates.push(draft.pdf_url);
  if (draft.pmcid) {
    pdfCandidates.push(`https://europepmc.org/backend/ptpmcrender.fcgi?accid=${draft.pmcid}&blobtype=pdf`);
  }

  // Try Unpaywall if DOI exists and we don't have a guaranteed PDF yet
  if (draft.doi) {
    const upw = await findUnpaywallPdf(draft.doi, config.userEmail);
    if (upw.pdfUrl && !pdfCandidates.includes(upw.pdfUrl)) pdfCandidates.push(upw.pdfUrl);
    if (!draft.url && upw.landingUrl) draft.url = upw.landingUrl;
  }

  // Sniff landing page for citation_pdf_url + fallback HTML snapshot
  const sniffTarget = draft.url || parsed.url || (draft.doi ? `https://doi.org/${draft.doi}` : '');
  let snapshotHtml = '';
  if (sniffTarget) {
    const sniffed = await sniffLandingPage(sniffTarget);
    mergeDraft(sniffed.meta);
    if (sniffed.pdfUrl && !pdfCandidates.includes(sniffed.pdfUrl)) {
      pdfCandidates.push(sniffed.pdfUrl);
    }
    snapshotHtml = sniffed.snapshotHtml;
  }

  // Fallback web URL
  const finalWebUrl =
    draft.url ||
    parsed.url ||
    (draft.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${draft.pmid}/` : '') ||
    (draft.doi ? `https://doi.org/${draft.doi}` : '');

  // Lookup journal impact factor & quartile
  const rank = draft.journal ? await lookupJournalRank(db, config, draft.journal, draft.issn) : null;
  const baseFilename = sanitizeFilename(
    [
      draft.year ? `[${draft.year}]` : '',
      rank?.impact_factor ? `[IF${rank.impact_factor}]` : '',
      draft.authors[0] ? draft.authors[0].split(/[,\s]+/)[0] : '',
      draft.title || draft.doi || draft.pmid || 'paper',
    ]
      .filter(Boolean)
      .join(' '),
    105
  );

  const metaForPaper: Partial<PaperRecord> = {
    title: draft.title || rawInput,
    authors: draft.authors,
    year: draft.year,
    journal: draft.journal,
    volume: draft.volume,
    issue: draft.issue,
    pages: draft.pages,
    doi: draft.doi,
    pmid: draft.pmid,
    pmcid: draft.pmcid,
    arxiv_id: draft.arxiv_id,
    openalex_id: draft.openalex_id,
    url: finalWebUrl,
    pdf_url: pdfCandidates[0] || '',
    abstract: draft.abstract,
    impact_factor: rank?.impact_factor ?? null,
    if_5yr: rank?.if_5yr ?? null,
    jcr_quartile: rank?.jcr_quartile || '',
    cas_division: rank?.cas_division || '',
    cas_top: Boolean(rank?.cas_top),
    chinese_core: rank?.chinese_core || '',
  };

  // Attempt downloading real PDF from candidates
  for (const candidate of pdfCandidates) {
    const pdfBuf = await tryDownloadPdf(candidate);
    if (pdfBuf) {
      const paper =
        existing && !existing.file_rel
          ? storage.attachFileToExistingPaper(existing.id, pdfBuf, `${baseFilename}.pdf`, {
              fileType: 'pdf',
              accessTier: 'free_oa',
              pdfUrl: candidate,
              metaPatch: {
                title: existing.title || metaForPaper.title,
                authors: existing.authors.length ? existing.authors : metaForPaper.authors,
                year: existing.year ?? metaForPaper.year,
                journal: existing.journal || metaForPaper.journal,
                abstract: existing.abstract || metaForPaper.abstract,
                impact_factor: existing.impact_factor ?? metaForPaper.impact_factor,
                if_5yr: existing.if_5yr ?? metaForPaper.if_5yr,
                jcr_quartile: existing.jcr_quartile || metaForPaper.jcr_quartile,
                cas_division: existing.cas_division || metaForPaper.cas_division,
                cas_top: existing.cas_top || metaForPaper.cas_top,
                chinese_core: existing.chinese_core || metaForPaper.chinese_core,
              },
            })
          : storage.ingestBuffer(pdfBuf, `${baseFilename}.pdf`, folder, {
              ...metaForPaper,
              pdf_url: candidate,
              access_tier: 'free_oa',
              file_type: 'pdf',
            });
      return {
        paper,
        access_tier: 'free_oa',
        downloaded: true,
        message: existing && !existing.file_rel ? '已为已有元数据条目补齐免费开放 PDF 并备份只读原件' : '已自动获取免费开放 PDF 并备份只读原件',
        web_url: finalWebUrl,
      };
    }
  }

  // Fallback 1: Save readable HTML snapshot if webpage is free to read
  if (snapshotHtml) {
    const htmlDoc = buildReadableSnapshotHtml(draft, snapshotHtml, finalWebUrl);
    const htmlBuf = Buffer.from(htmlDoc, 'utf-8');
    const paper =
      existing && !existing.file_rel
        ? storage.attachFileToExistingPaper(existing.id, htmlBuf, `${baseFilename}.html`, {
            fileType: 'html',
            accessTier: 'free_web',
          })
        : storage.ingestBuffer(htmlBuf, `${baseFilename}.html`, folder, {
            ...metaForPaper,
            access_tier: 'free_web',
            file_type: 'html',
          });
    return {
      paper,
      access_tier: 'free_web',
      downloaded: true,
      message: '未找到直链 OA PDF，已保存免费网页正文阅读快照并保留原文网址',
      web_url: finalWebUrl,
    };
  }

  // Fallback 2: Save structured metadata + direct web/proxy link (paid or login-walled)
  const proxyUrl =
    config.campusProxyPrefix && finalWebUrl
      ? `${config.campusProxyPrefix}${encodeURIComponent(finalWebUrl)}`
      : undefined;

  if (existing) {
    return {
      paper: existing,
      access_tier: existing.access_tier,
      downloaded: Boolean(existing.file_rel),
      message: `该文献已在文库中（暂无免费全文）：${existing.cite_key}`,
      web_url: finalWebUrl || existing.url,
      proxy_url: proxyUrl,
    };
  }

  const paper = storage.createMetadataOnlyPaper(folder, {
    ...metaForPaper,
    access_tier: 'paid_link',
  });
  return {
    paper,
    access_tier: 'paid_link',
    downloaded: false,
    message: '该文献暂无免费开放全文，已收藏元数据/分区标签与网页直达链接（可在设置中配置校园网代理或付费源）',
    web_url: finalWebUrl,
    proxy_url: proxyUrl,
  };
}
