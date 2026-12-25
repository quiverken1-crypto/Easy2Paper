import * as cheerio from 'cheerio';
import { sanitizeFilename } from '../config.js';
import type { PaperDB } from '../db.js';
import type { LibraryStorage } from '../storage.js';
import type { AppConfig, FetchOutcome, PaperRecord } from '../types.js';
import { lookupJournalRank } from './rankBridge.js';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEFAULT_POLITE_EMAIL = 'easy2paper.openaccess@gmail.com';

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
  is_oa: boolean;
  pdf_candidates: string[];
  landing_candidates: string[];
}

function pushUnique(list: string[], url?: string | null): void {
  if (!url) return;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return;
  if (!list.includes(trimmed)) list.push(trimmed);
}

/**
 * Prioritize direct zero-Cloudflare open repositories first, publisher PDFs next,
 * and Cloudflare-prone render gateways (europepmc.org / pmc.ncbi.nlm.nih.gov) last.
 */
function scorePdfCandidate(url: string): number {
  const u = url.toLowerCase();
  if (u.includes('pmc-oa-opendata.s3.amazonaws.com')) return 100;
  if (u.includes('arxiv.org/pdf/')) return 95;
  if (u.includes('zenodo.org/') || u.includes('osf.io/') || u.includes('biorxiv.org/') || u.includes('medrxiv.org/')) return 90;
  if (u.includes('nature.com/') || u.includes('plos.org/') || u.includes('frontiersin.org/') || u.includes('mdpi.com/') || u.includes('biomedcentral.com/') || u.includes('springeropen.com/')) return 85;
  if (u.includes('europepmc.org')) return 10;
  if (u.includes('pmc.ncbi.nlm.nih.gov')) return 15;
  return 60;
}

/**
 * Expand missing DOI / PMID / PMCID using the official NCBI ID Converter API.
 * Mirrors the approach used in Google's `paper-finder` skill (`pmc.py`).
 */
async function expandNcbiIds(draft: MetaDraft): Promise<void> {
  const id = draft.pmcid || draft.pmid || draft.doi;
  if (!id) return;
  if (draft.pmcid && draft.pmid && draft.doi) return;
  try {
    const u = new URL('https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/');
    u.searchParams.set('ids', id);
    u.searchParams.set('format', 'json');
    const resp = await fetch(u, { headers: { 'User-Agent': BROWSER_UA }, signal: AbortSignal.timeout(8000) });
    if (!resp.ok) return;
    const json = (await resp.json()) as {
      records?: Array<{ doi?: string; pmid?: number | string; pmcid?: string; status?: string }>;
    };
    const rec = json.records?.[0];
    if (!rec || rec.status === 'error') return;
    if (!draft.doi && rec.doi) draft.doi = String(rec.doi).toLowerCase();
    if (!draft.pmid && rec.pmid) draft.pmid = String(rec.pmid);
    if (!draft.pmcid && rec.pmcid) draft.pmcid = String(rec.pmcid).toUpperCase();
  } catch {
    // ignore transient lookup failure
  }
}

function normalizePmcid(raw?: string): string {
  if (!raw) return '';
  const m = String(raw).match(/(?:pmc)?(\d{5,})/i);
  return m ? `PMC${m[1]}` : '';
}

/**
 * Download PDF directly from the official AWS Open Data PMC S3 bucket (`pmc-oa-opendata`).
 * Zero Cloudflare challenges, high throughput, strictly for PMC Open Access subset papers.
 */
async function tryPmcAwsS3Pdf(pmcid: string): Promise<{ buffer: Buffer; s3Url: string } | null> {
  if (!pmcid || !/^PMC\d+$/i.test(pmcid)) return null;
  const cleanPmc = pmcid.toUpperCase();
  try {
    const listUrl = `https://pmc-oa-opendata.s3.amazonaws.com/?prefix=${encodeURIComponent(cleanPmc)}.`;
    const listResp = await fetch(listUrl, { signal: AbortSignal.timeout(10000) });
    if (!listResp.ok) return null;
    const xml = await listResp.text();
    const $ = cheerio.load(xml, { xmlMode: true });
    const keys: string[] = [];
    $('Contents > Key').each((_, el) => {
      const k = $(el).text().trim();
      if (k) keys.push(k);
    });
    if (keys.length === 0) return null;

    // Pick highest version PDF: <PMCID>.<ver>/<PMCID>.<ver>.pdf
    const verRegex = new RegExp(`^${cleanPmc}\\.(\\d+)/${cleanPmc}\\.(\\d+)\\.pdf$`, 'i');
    const pdfMatches = keys
      .map((k) => {
        const m = k.match(verRegex);
        return m ? { key: k, ver: Number(m[1]) } : null;
      })
      .filter((x): x is { key: string; ver: number } => Boolean(x))
      .sort((a, b) => b.ver - a.ver);

    const anyPdfKey = pdfMatches[0]?.key || keys.find((k) => k.toLowerCase().endsWith('.pdf'));
    if (!anyPdfKey) return null;

    const s3Url = `https://pmc-oa-opendata.s3.amazonaws.com/${anyPdfKey}`;
    const pdfResp = await fetch(s3Url, { signal: AbortSignal.timeout(60000) });
    if (!pdfResp.ok) return { buffer: Buffer.alloc(0), s3Url };
    const buf = Buffer.from(await pdfResp.arrayBuffer());
    if (buf.length > 100 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
      return { buffer: buf, s3Url };
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchMetadataFromOpenAlex(parsed: ParsedInput, config: AppConfig): Promise<Partial<MetaDraft> | null> {
  try {
    let endpoint = '';
    if (parsed.doi) endpoint = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(parsed.doi)}`;
    else if (parsed.pmid) endpoint = `https://api.openalex.org/works/pmid:${parsed.pmid}`;
    else if (parsed.pmcid) endpoint = `https://api.openalex.org/works/pmcid:${parsed.pmcid}`;
    else return null;

    const u = new URL(endpoint);
    u.searchParams.set('mailto', config.userEmail?.trim() || DEFAULT_POLITE_EMAIL);
    if (config.openAlexApiKey) u.searchParams.set('api_key', config.openAlexApiKey);

    const resp = await fetch(u, { headers: { 'User-Agent': BROWSER_UA }, signal: AbortSignal.timeout(10000) });
    if (!resp.ok) return null;
    const it = (await resp.json()) as Record<string, unknown>;
    const ids = (it.ids as Record<string, string> | undefined) || {};
    const loc = (it.best_oa_location as Record<string, unknown> | null) || null;
    const allLocs = (it.locations as Array<Record<string, unknown>> | undefined) || [];
    const primary = (it.primary_location as Record<string, unknown> | null) || null;
    const oaObj = (it.open_access as { is_oa?: boolean; oa_url?: string } | undefined) || {};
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

    const pdf_candidates: string[] = [];
    const landing_candidates: string[] = [];
    pushUnique(pdf_candidates, String(loc?.pdf_url || ''));
    pushUnique(pdf_candidates, String(oaObj.oa_url && /\.pdf(\?|$)/i.test(oaObj.oa_url) ? oaObj.oa_url : ''));
    pushUnique(landing_candidates, String(loc?.landing_page_url || ''));
    pushUnique(landing_candidates, String(primary?.landing_page_url || ''));
    for (const l of allLocs) {
      pushUnique(pdf_candidates, String(l.pdf_url || ''));
      if (l.is_oa) pushUnique(landing_candidates, String(l.landing_page_url || ''));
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
      pmcid: normalizePmcid(ids.pmcid) || normalizePmcid(parsed.pmcid),
      openalex_id: String(it.id || '').replace('https://openalex.org/', ''),
      url: String(loc?.landing_page_url || primary?.landing_page_url || parsed.url || ''),
      pdf_url: pdf_candidates[0] || '',
      abstract,
      is_oa: Boolean(oaObj.is_oa) || pdf_candidates.length > 0,
      pdf_candidates,
      landing_candidates,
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
    const pmcid = String(it.pmcid || parsed.pmcid || '').toUpperCase();
    const journalInfo = (it.journalInfo as Record<string, unknown> | undefined) || {};
    const journalObj = (journalInfo.journal as Record<string, unknown> | undefined) || {};
    const urls =
      (it.fullTextUrlList as {
        fullTextUrl?: Array<{ documentStyle?: string; availabilityCode?: string; url?: string }>;
      })?.fullTextUrl || [];
    const pdf_candidates: string[] = [];
    const landing_candidates: string[] = [];
    for (const u of urls) {
      if (u.availabilityCode === 'OA' || u.availabilityCode === 'F') {
        if (u.documentStyle === 'pdf') pushUnique(pdf_candidates, u.url);
        else pushUnique(landing_candidates, u.url);
      }
    }
    const isOA = String(it.isOpenAccess || '').toUpperCase() === 'Y' || pdf_candidates.length > 0;
    if (pmcid && isOA) {
      pushUnique(pdf_candidates, `https://europepmc.org/backend/ptpmcrender.fcgi?accid=${pmcid}&blobtype=pdf`);
      pushUnique(landing_candidates, `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`);
    }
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
      url: pmcid ? `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/` : parsed.url,
      pdf_url: pdf_candidates[0] || '',
      abstract: String(it.abstractText || '').replace(/<[^>]+>/g, '').trim(),
      is_oa: isOA,
      pdf_candidates,
      landing_candidates,
    };
  } catch {
    return null;
  }
}

async function fetchMetadataFromSemanticScholar(parsed: ParsedInput, config: AppConfig): Promise<Partial<MetaDraft> | null> {
  try {
    const id = parsed.doi
      ? `DOI:${parsed.doi}`
      : parsed.pmid
      ? `PMID:${parsed.pmid}`
      : parsed.arxivId
      ? `ARXIV:${parsed.arxivId}`
      : '';
    if (!id) return null;
    const url = new URL(`https://api.semanticscholar.org/graph/v1/paper/${encodeURIComponent(id)}`);
    url.searchParams.set('fields', 'title,authors,year,venue,journal,externalIds,openAccessPdf,isOpenAccess,abstract,url');
    const headers: Record<string, string> = { 'User-Agent': BROWSER_UA };
    if (config.semanticScholarKey) headers['x-api-key'] = config.semanticScholarKey;
    const resp = await fetch(url, { headers, signal: AbortSignal.timeout(9000) });
    if (!resp.ok) return null;
    const it = (await resp.json()) as Record<string, unknown>;
    const ext = (it.externalIds as Record<string, string> | undefined) || {};
    const oaPdfUrl = String((it.openAccessPdf as { url?: string } | null)?.url || '');
    const journalObj = (it.journal as { name?: string; volume?: string; pages?: string } | undefined) || {};
    const pdf_candidates: string[] = [];
    pushUnique(pdf_candidates, oaPdfUrl);
    return {
      title: String(it.title || '').trim(),
      authors: ((it.authors as Array<{ name?: string }>) || []).map((a) => a.name || '').filter(Boolean),
      year: it.year ? Number(it.year) : null,
      journal: journalObj.name || String(it.venue || ''),
      volume: journalObj.volume || '',
      pages: journalObj.pages || '',
      doi: ext.DOI ? ext.DOI.toLowerCase() : parsed.doi,
      pmid: ext.PubMed || parsed.pmid,
      pmcid: ext.PubMedCentral
        ? ext.PubMedCentral.toUpperCase().startsWith('PMC')
          ? ext.PubMedCentral.toUpperCase()
          : `PMC${ext.PubMedCentral}`
        : parsed.pmcid,
      arxiv_id: ext.ArXiv || parsed.arxivId,
      abstract: String(it.abstract || ''),
      url: String(it.url || ''),
      pdf_url: oaPdfUrl,
      is_oa: Boolean(it.isOpenAccess) || Boolean(oaPdfUrl),
      pdf_candidates,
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
    const links = (m.link as Array<{ URL?: string; 'content-type'?: string }> | undefined) || [];
    const pdf_candidates: string[] = [];
    for (const l of links) {
      if (!l.URL) continue;
      if (l['content-type'] === 'application/pdf' || /\.pdf(\?|$)/i.test(l.URL)) {
        pushUnique(pdf_candidates, l.URL);
      }
    }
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
      pdf_candidates,
    };
  } catch {
    return null;
  }
}

async function findUnpaywallAllLocations(
  doi: string,
  email: string
): Promise<{ pdfUrls: string[]; landingUrls: string[]; isOa: boolean }> {
  if (!doi) return { pdfUrls: [], landingUrls: [], isOa: false };
  try {
    const contact = email && email.trim() && !email.includes('example.com') ? email.trim() : DEFAULT_POLITE_EMAIL;
    const resp = await fetch(
      `https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(contact)}`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!resp.ok) return { pdfUrls: [], landingUrls: [], isOa: false };
    const json = (await resp.json()) as {
      is_oa?: boolean;
      best_oa_location?: { url_for_pdf?: string; url_for_landing_page?: string };
      oa_locations?: Array<{ url_for_pdf?: string; url_for_landing_page?: string }>;
    };
    const pdfUrls: string[] = [];
    const landingUrls: string[] = [];
    pushUnique(pdfUrls, json.best_oa_location?.url_for_pdf);
    pushUnique(landingUrls, json.best_oa_location?.url_for_landing_page);
    for (const loc of json.oa_locations || []) {
      pushUnique(pdfUrls, loc.url_for_pdf);
      pushUnique(landingUrls, loc.url_for_landing_page);
    }
    return { pdfUrls, landingUrls, isOa: Boolean(json.is_oa) || pdfUrls.length > 0 };
  } catch {
    return { pdfUrls: [], landingUrls: [], isOa: false };
  }
}

async function tryDownloadPdf(url: string): Promise<{ buffer: Buffer | null; wafBlocked: boolean; status: number }> {
  if (!url || !/^https?:\/\//i.test(url)) return { buffer: null, wafBlocked: false, status: 0 };
  try {
    const origin = new URL(url).origin + '/';
    const resp = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'application/pdf,application/octet-stream,*/*;q=0.8',
        Referer: origin,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(22000),
    });
    const cfMitigated = (resp.headers.get('cf-mitigated') || '').toLowerCase();
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length > 100 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
      return { buffer: buf, wafBlocked: false, status: resp.status };
    }
    const snippet = buf.subarray(0, 1200).toString('utf8');
    const wafBlocked =
      cfMitigated.includes('challenge') ||
      ((resp.status === 403 || resp.status === 503) &&
        /just a moment|challenge-platform|cloudflare|attention required/i.test(snippet));
    return { buffer: null, wafBlocked, status: resp.status };
  } catch {
    return { buffer: null, wafBlocked: false, status: 0 };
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
  wafBlocked: boolean;
}> {
  const empty = { pdfUrl: '', meta: {}, snapshotHtml: '', wafBlocked: false };
  if (!url || !/^https?:\/\//i.test(url)) return empty;
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });
    const cfMitigated = (resp.headers.get('cf-mitigated') || '').toLowerCase();
    const ct = resp.headers.get('content-type') || '';
    const html = await resp.text();
    const wafBlocked =
      cfMitigated.includes('challenge') ||
      ((resp.status === 403 || resp.status === 503) &&
        /just a moment|challenge-platform|cloudflare/i.test(html.slice(0, 1500)));
    if (!resp.ok || !ct.includes('html') || wafBlocked) {
      return { ...empty, wafBlocked };
    }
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

    // Require genuine article body text (exclude JS-only PMC shells)
    $('script, style, nav, footer, header, aside, noscript').remove();
    const articleEl = $('article').first().length
      ? $('article').first()
      : $('main').first().length
      ? $('main').first()
      : $('body');
    const plainTextLen = articleEl.text().replace(/\s+/g, ' ').trim().length;
    const isPaywall = /purchase pdf|buy this article|institutional login|subscribe to read|access through your institution/i.test(
      html
    );
    const snapshotHtml = plainTextLen > 1200 && !isPaywall ? articleEl.html() || '' : '';

    return { pdfUrl, meta: parsedMeta, snapshotHtml, wafBlocked: false };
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

  // Deduplicate if already in library WITH a local file
  const existing = db.findPaperByIdentifier({
    doi: parsed.doi || options.hints?.doi,
    pmid: parsed.pmid || options.hints?.pmid,
    arxiv_id: parsed.arxivId || options.hints?.arxiv_id,
  });
  if (existing && existing.file_rel) {
    return {
      paper: existing,
      access_tier: existing.access_tier,
      downloaded: true,
      message: `该文献已在文库中：${existing.cite_key}`,
      web_url: existing.url,
    };
  }

  // Merge metadata from ALL sources without ever discarding candidate PDF URLs
  const draft: MetaDraft = {
    title: options.hints?.title || existing?.title || '',
    authors: options.hints?.authors?.length ? options.hints.authors : existing?.authors || [],
    year: options.hints?.year ?? existing?.year ?? null,
    journal: options.hints?.journal || existing?.journal || '',
    volume: options.hints?.volume || existing?.volume || '',
    issue: options.hints?.issue || existing?.issue || '',
    pages: options.hints?.pages || existing?.pages || '',
    issn: options.hints?.issn || '',
    doi: parsed.doi || options.hints?.doi || existing?.doi || '',
    pmid: parsed.pmid || options.hints?.pmid || existing?.pmid || '',
    pmcid: parsed.pmcid || options.hints?.pmcid || existing?.pmcid || '',
    arxiv_id: parsed.arxivId || options.hints?.arxiv_id || existing?.arxiv_id || '',
    openalex_id: options.hints?.openalex_id || existing?.openalex_id || '',
    url: options.hints?.url || parsed.url || existing?.url || '',
    pdf_url: options.hints?.pdf_url || existing?.pdf_url || '',
    abstract: options.hints?.abstract || existing?.abstract || '',
    is_oa: Boolean(options.hints?.pdf_url || existing?.access_tier === 'free_oa'),
    pdf_candidates: [],
    landing_candidates: [],
  };

  if (parsed.url && /\.pdf(\?|$)/i.test(parsed.url)) pushUnique(draft.pdf_candidates, parsed.url);
  pushUnique(draft.pdf_candidates, options.hints?.pdf_url);
  pushUnique(draft.pdf_candidates, existing?.pdf_url);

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
    if (!draft.pmcid && src.pmcid) draft.pmcid = normalizePmcid(src.pmcid);
    if (!draft.openalex_id && src.openalex_id) draft.openalex_id = src.openalex_id;
    if (!draft.url && src.url) draft.url = src.url;
    if (!draft.abstract && src.abstract) draft.abstract = src.abstract;
    if (src.is_oa) draft.is_oa = true;
    for (const u of src.pdf_candidates || []) pushUnique(draft.pdf_candidates, u);
    pushUnique(draft.pdf_candidates, src.pdf_url);
    for (const u of src.landing_candidates || []) pushUnique(draft.landing_candidates, u);
  };

  // Query ALL authoritative free academic sources concurrently!
  const effectiveParsed: ParsedInput = {
    doi: draft.doi,
    pmid: draft.pmid,
    pmcid: draft.pmcid,
    arxivId: draft.arxiv_id,
    url: draft.url,
  };

  const [oaMeta, epmcMeta, s2Meta] = await Promise.all([
    fetchMetadataFromOpenAlex(effectiveParsed, config),
    fetchMetadataFromEuropePMC(effectiveParsed),
    fetchMetadataFromSemanticScholar(effectiveParsed, config),
  ]);
  mergeDraft(oaMeta);
  mergeDraft(epmcMeta);
  mergeDraft(s2Meta);

  // Expand missing DOI / PMID / PMCID via NCBI ID Converter
  await expandNcbiIds(draft);

  // Query Crossref + Unpaywall ALL locations when DOI is known
  const [crMeta, upw] = await Promise.all([
    draft.doi ? fetchMetadataFromCrossref(draft.doi) : Promise.resolve(null),
    draft.doi ? findUnpaywallAllLocations(draft.doi, config.userEmail) : Promise.resolve({ pdfUrls: [], landingUrls: [], isOa: false }),
  ]);
  mergeDraft(crMeta);
  if (upw.isOa) draft.is_oa = true;
  for (const u of upw.pdfUrls) pushUnique(draft.pdf_candidates, u);
  for (const u of upw.landingUrls) pushUnique(draft.landing_candidates, u);

  // Direct preprint PDF URLs
  if (draft.arxiv_id) {
    pushUnique(draft.pdf_candidates, `https://arxiv.org/pdf/${draft.arxiv_id}.pdf`);
    if (!draft.url) draft.url = `https://arxiv.org/abs/${draft.arxiv_id}`;
    if (!draft.journal) draft.journal = 'arXiv';
    draft.is_oa = true;
  }
  if (draft.doi.startsWith('10.1101/')) {
    pushUnique(draft.pdf_candidates, `https://www.medrxiv.org/content/${draft.doi}.full.pdf`);
    pushUnique(draft.pdf_candidates, `https://www.biorxiv.org/content/${draft.doi}.full.pdf`);
    draft.is_oa = true;
  }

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

  const bestPdfUrl = [...draft.pdf_candidates].sort((a, b) => scorePdfCandidate(b) - scorePdfCandidate(a))[0] || '';
  const finalWebUrl =
    draft.url ||
    draft.landing_candidates[0] ||
    parsed.url ||
    (draft.pmcid ? `https://pmc.ncbi.nlm.nih.gov/articles/${draft.pmcid}/` : '') ||
    (draft.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${draft.pmid}/` : '') ||
    (draft.doi ? `https://doi.org/${draft.doi}` : '');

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
    pdf_url: bestPdfUrl,
    abstract: draft.abstract,
    impact_factor: rank?.impact_factor ?? null,
    if_5yr: rank?.if_5yr ?? null,
    jcr_quartile: rank?.jcr_quartile || '',
    cas_division: rank?.cas_division || '',
    cas_top: Boolean(rank?.cas_top),
    chinese_core: rank?.chinese_core || '',
  };

  // Helper to either attach to existing metadata-only paper or ingest new paper
  const saveDownloaded = (
    buf: Buffer,
    ext: '.pdf' | '.html',
    accessTier: 'free_oa' | 'free_web',
    pdfSourceUrl?: string
  ): PaperRecord => {
    if (existing && !existing.file_rel) {
      return storage.attachFileToExistingPaper(existing.id, buf, `${baseFilename}${ext}`, {
        fileType: ext === '.pdf' ? 'pdf' : 'html',
        accessTier,
        pdfUrl: pdfSourceUrl,
        metaPatch: {
          title: existing.title || metaForPaper.title,
          authors: existing.authors.length ? existing.authors : metaForPaper.authors,
          year: existing.year ?? metaForPaper.year,
          journal: existing.journal || metaForPaper.journal,
          abstract: existing.abstract || metaForPaper.abstract,
          pmcid: existing.pmcid || metaForPaper.pmcid,
          pmid: existing.pmid || metaForPaper.pmid,
          doi: existing.doi || metaForPaper.doi,
          impact_factor: existing.impact_factor ?? metaForPaper.impact_factor,
          if_5yr: existing.if_5yr ?? metaForPaper.if_5yr,
          jcr_quartile: existing.jcr_quartile || metaForPaper.jcr_quartile,
          cas_division: existing.cas_division || metaForPaper.cas_division,
          cas_top: existing.cas_top || metaForPaper.cas_top,
          chinese_core: existing.chinese_core || metaForPaper.chinese_core,
        },
      });
    }
    return storage.ingestBuffer(buf, `${baseFilename}${ext}`, folder, {
      ...metaForPaper,
      pdf_url: pdfSourceUrl || metaForPaper.pdf_url,
      access_tier: accessTier,
      file_type: ext === '.pdf' ? 'pdf' : 'html',
    });
  };

  // 1. PRIORITY #1: Official PMC AWS S3 Open Data Bucket (ZERO Cloudflare!)
  draft.pmcid = normalizePmcid(draft.pmcid);
  if (draft.pmcid) {
    const s3Res = await tryPmcAwsS3Pdf(draft.pmcid);
    if (s3Res && s3Res.buffer.length > 100) {
      const paper = saveDownloaded(s3Res.buffer, '.pdf', 'free_oa', s3Res.s3Url);
      return {
        paper,
        access_tier: 'free_oa',
        downloaded: true,
        message: `已通过 PMC AWS S3 官方开放数据直下免费 PDF（${draft.pmcid}）并备份只读原件`,
        web_url: finalWebUrl,
      };
    } else if (s3Res?.s3Url) {
      pushUnique(draft.pdf_candidates, s3Res.s3Url);
    }
  }

  // 2. PRIORITY #2: Try ALL collected PDF candidates ordered by zero-WAF score
  const orderedCandidates = [...draft.pdf_candidates].sort((a, b) => scorePdfCandidate(b) - scorePdfCandidate(a));
  let anyWafBlocked = false;
  for (const candidate of orderedCandidates) {
    const dl = await tryDownloadPdf(candidate);
    if (dl.buffer) {
      const paper = saveDownloaded(dl.buffer, '.pdf', 'free_oa', candidate);
      return {
        paper,
        access_tier: 'free_oa',
        downloaded: true,
        message: existing ? '已为已有条目补齐免费开放 PDF 并备份只读原件' : '已自动获取免费开放 PDF 并备份只读原件',
        web_url: finalWebUrl,
      };
    }
    if (dl.wafBlocked) anyWafBlocked = true;
  }

  // 3. PRIORITY #3: Sniff landing pages for citation_pdf_url or free HTML snapshot
  const sniffTargets: string[] = [];
  pushUnique(sniffTargets, draft.doi ? `https://doi.org/${draft.doi}` : '');
  for (const u of draft.landing_candidates) pushUnique(sniffTargets, u);
  pushUnique(sniffTargets, finalWebUrl);

  let snapshotHtml = '';
  for (const target of sniffTargets.slice(0, 2)) {
    const sniffed = await sniffLandingPage(target);
    mergeDraft(sniffed.meta);
    if (sniffed.wafBlocked) anyWafBlocked = true;
    if (sniffed.pdfUrl && !orderedCandidates.includes(sniffed.pdfUrl)) {
      orderedCandidates.unshift(sniffed.pdfUrl);
      const dl = await tryDownloadPdf(sniffed.pdfUrl);
      if (dl.buffer) {
        const paper = saveDownloaded(dl.buffer, '.pdf', 'free_oa', sniffed.pdfUrl);
        return {
          paper,
          access_tier: 'free_oa',
          downloaded: true,
          message: '已从论文网页自动嗅探并下载免费 PDF（只读原件已备份）',
          web_url: finalWebUrl,
        };
      }
      if (dl.wafBlocked) anyWafBlocked = true;
    }
    if (!snapshotHtml && sniffed.snapshotHtml) {
      snapshotHtml = sniffed.snapshotHtml;
    }
  }

  // 4. If a verified FREE OA PDF exists but publisher/PMC enabled Cloudflare browser verification:
  // NEVER misclassify it as `paid_link`! Mark as `free_oa` + `needs_browser_capture: true`.
  const refreshedBestPdf =
    [...orderedCandidates].sort((a, b) => scorePdfCandidate(b) - scorePdfCandidate(a))[0] || '';
  if (refreshedBestPdf && (anyWafBlocked || draft.is_oa)) {
    const captureUrl = refreshedBestPdf;
    const paper = existing
      ? db.updatePaper(existing.id, {
          ...metaForPaper,
          access_tier: 'free_oa',
          pdf_url: captureUrl,
          url: finalWebUrl,
        })!
      : storage.createMetadataOnlyPaper(folder, {
          ...metaForPaper,
          access_tier: 'free_oa',
          pdf_url: captureUrl,
          url: finalWebUrl,
        });
    return {
      paper,
      access_tier: 'free_oa',
      downloaded: false,
      needs_browser_capture: true,
      candidate_pdf_urls: orderedCandidates,
      message: '已发现免费开放 PDF（出版商启用了浏览器验证），可点击「内置浏览器捕获下载」或用浏览器插件一键入库',
      web_url: finalWebUrl,
    };
  }

  // 5. Readable HTML snapshot fallback
  if (snapshotHtml) {
    const htmlDoc = buildReadableSnapshotHtml(draft, snapshotHtml, finalWebUrl);
    const paper = saveDownloaded(Buffer.from(htmlDoc, 'utf-8'), '.html', 'free_web');
    return {
      paper,
      access_tier: 'free_web',
      downloaded: true,
      message: '未找到直链 OA PDF，已保存免费网页正文阅读快照并保留原文网址',
      web_url: finalWebUrl,
    };
  }

  // 6. Genuine paywall / no free OA copy located
  const proxyUrl =
    config.campusProxyPrefix && finalWebUrl
      ? `${config.campusProxyPrefix}${encodeURIComponent(finalWebUrl)}`
      : undefined;

  if (existing) {
    return {
      paper: existing,
      access_tier: existing.access_tier,
      downloaded: false,
      message: `该文献已在文库中（暂未找到免费全文）：${existing.cite_key}`,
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
    message: '暂未找到免费开放全文，已收藏元数据/分区标签与网页直达链接（可通过浏览器插件或校园网下载后附加）',
    web_url: finalWebUrl,
    proxy_url: proxyUrl,
  };
}
