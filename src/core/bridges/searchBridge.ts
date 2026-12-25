import * as cheerio from 'cheerio';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { PaperDB } from '../db.js';
import type { AppConfig, SearchResult } from '../types.js';
import { lookupJournalRank } from './rankBridge.js';

const execFileAsync = promisify(execFile);

const UA = 'Easy2Paper/0.1 (Academic Literature Manager; mailto:research@easy2paper.local)';

function normalizeDoi(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim()
    .toLowerCase();
}

function normalizeTitle(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '').trim();
}

function rebuildOpenAlexAbstract(inverted?: Record<string, number[]>): string {
  if (!inverted) return '';
  const words: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(inverted)) {
    for (const pos of positions) {
      words.push([pos, word]);
    }
  }
  words.sort((a, b) => a[0] - b[0]);
  return words.map((w) => w[1]).join(' ');
}

export async function searchEuropePMC(query: string, limit: number): Promise<SearchResult[]> {
  const url = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
  url.searchParams.set('query', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('resultType', 'core');
  url.searchParams.set('pageSize', String(Math.min(limit, 25)));

  const resp = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
  if (!resp.ok) throw new Error(`EuropePMC HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    resultList?: { result?: Array<Record<string, unknown>> };
  };
  const items = data.resultList?.result || [];
  return items.map((it): SearchResult => {
    const doi = normalizeDoi(String(it.doi || ''));
    const pmid = String(it.pmid || '');
    const pmcid = String(it.pmcid || '');
    const journalInfo = (it.journalInfo as Record<string, unknown> | undefined) || {};
    const journalObj = (journalInfo.journal as Record<string, unknown> | undefined) || {};
    const journal = String(it.journalTitle || journalObj.title || '');
    const issn = String(journalObj.issn || '');
    const fullTextUrls = ((it.fullTextUrlList as { fullTextUrl?: Array<{ documentStyle?: string; availabilityCode?: string; url?: string }> })?.fullTextUrl || []);
    const oaPdfEntries = fullTextUrls.filter(
      (u) => u.documentStyle === 'pdf' && (u.availabilityCode === 'OA' || u.availabilityCode === 'F') && u.url
    );
    // Prefer non-europepmc publisher PDF URLs (europepmc often serves Cloudflare challenges to non-browser clients)
    const directPublisherPdf = oaPdfEntries.find((u) => !/europepmc\.org/i.test(u.url || ''))?.url || '';
    const pdfUrl =
      directPublisherPdf ||
      oaPdfEntries[0]?.url ||
      (pmcid && String(it.isOpenAccess || '').toUpperCase() === 'Y'
        ? `https://europepmc.org/backend/ptpmcrender.fcgi?accid=${pmcid}&blobtype=pdf`
        : '');
    const webUrl = pmcid
      ? `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`
      : pmid
      ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`
      : doi
      ? `https://doi.org/${doi}`
      : '';
    const authorStr = String(it.authorString || '');
    const authors = authorStr
      ? authorStr.split(/,\s*/).map((a) => a.replace(/\.$/, '').trim()).filter(Boolean)
      : [];
    const isOA = String(it.isOpenAccess || '').toUpperCase() === 'Y' || oaPdfEntries.length > 0;
    const hasFreeWeb = Boolean(pmcid) || fullTextUrls.some((u) => u.availabilityCode === 'F' || u.availabilityCode === 'OA');

    return {
      key: doi ? `doi:${doi}` : pmid ? `pmid:${pmid}` : `title:${normalizeTitle(String(it.title || ''))}`,
      source: 'pubmed',
      sources: ['pubmed'],
      title: String(it.title || '').replace(/<[^>]+>/g, '').replace(/\.$/, '').trim(),
      authors,
      year: it.pubYear ? Number(it.pubYear) : null,
      journal,
      volume: String(it.journalVolume || ''),
      issue: String(journalInfo.issue || ''),
      pages: String(it.pageInfo || ''),
      issn,
      doi,
      pmid,
      pmcid,
      arxiv_id: '',
      openalex_id: '',
      s2_id: '',
      url: webUrl,
      pdf_url: pdfUrl,
      abstract: String(it.abstractText || '').replace(/<[^>]+>/g, '').trim(),
      cited_by_count: it.citedByCount != null ? Number(it.citedByCount) : undefined,
      access_tier: pdfUrl && isOA ? 'free_oa' : hasFreeWeb ? 'free_web' : 'paid_link',
    };
  });
}

export async function searchOpenAlex(query: string, limit: number, config: AppConfig): Promise<SearchResult[]> {
  const url = new URL('https://api.openalex.org/works');
  url.searchParams.set('search', query);
  url.searchParams.set('per-page', String(Math.min(limit, 25)));
  if (config.userEmail) url.searchParams.set('mailto', config.userEmail);
  if (config.openAlexApiKey) url.searchParams.set('api_key', config.openAlexApiKey);

  const resp = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
  if (!resp.ok) throw new Error(`OpenAlex HTTP ${resp.status}`);
  const data = (await resp.json()) as { results?: Array<Record<string, unknown>> };
  const items = data.results || [];
  return items.map((it): SearchResult => {
    const doi = normalizeDoi(String(it.doi || ''));
    const oaId = String(it.id || '').replace('https://openalex.org/', '');
    const ids = (it.ids as Record<string, string> | undefined) || {};
    const pmid = ids.pmid ? ids.pmid.replace(/^https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\//i, '').replace(/\/$/, '') : '';
    const pmcidMatch = String(ids.pmcid || '').match(/(?:pmc)?(\d{5,})/i);
    const pmcid = pmcidMatch ? `PMC${pmcidMatch[1]}` : '';
    const loc = (it.best_oa_location as Record<string, unknown> | null) || null;
    const allLocs = (it.locations as Array<Record<string, unknown>> | undefined) || [];
    const primaryLoc = (it.primary_location as Record<string, unknown> | null) || null;
    const src = ((primaryLoc?.source || loc?.source) as Record<string, unknown> | undefined) || {};
    const journal = String(src.display_name || '');
    const issn = Array.isArray(src.issn) ? String(src.issn[0] || '') : String(src.issn_l || '');
    const allPdfUrls = [
      String(loc?.pdf_url || ''),
      ...allLocs.map((l) => String(l.pdf_url || '')),
    ].filter(Boolean);
    const preferredPdf =
      allPdfUrls.find((u) => !/europepmc\.org|pmc\.ncbi\.nlm\.nih\.gov/i.test(u)) || allPdfUrls[0] || '';
    const pdfUrl = preferredPdf;
    const landingUrl = String(loc?.landing_page_url || primaryLoc?.landing_page_url || (doi ? `https://doi.org/${doi}` : ''));
    const biblio = (it.biblio as Record<string, string> | undefined) || {};
    const authorships = (it.authorships as Array<{ author?: { display_name?: string } }>) || [];
    const authors = authorships.map((a) => a.author?.display_name || '').filter(Boolean);
    const oaObj = (it.open_access as { is_oa?: boolean } | undefined) || {};
    const pages = biblio.first_page && biblio.last_page
      ? `${biblio.first_page}-${biblio.last_page}`
      : biblio.first_page || '';

    return {
      key: doi ? `doi:${doi}` : pmid ? `pmid:${pmid}` : `oa:${oaId}`,
      source: 'openalex',
      sources: ['openalex'],
      title: String(it.title || it.display_name || '').trim(),
      authors,
      year: it.publication_year ? Number(it.publication_year) : null,
      journal,
      volume: String(biblio.volume || ''),
      issue: String(biblio.issue || ''),
      pages,
      issn,
      doi,
      pmid,
      pmcid,
      arxiv_id: '',
      openalex_id: oaId,
      s2_id: '',
      url: landingUrl,
      pdf_url: pdfUrl,
      abstract: rebuildOpenAlexAbstract(it.abstract_inverted_index as Record<string, number[]> | undefined),
      cited_by_count: it.cited_by_count != null ? Number(it.cited_by_count) : undefined,
      access_tier: pdfUrl ? 'free_oa' : oaObj.is_oa ? 'free_web' : 'paid_link',
    };
  });
}

export async function searchSemanticScholar(query: string, limit: number, config: AppConfig): Promise<SearchResult[]> {
  const url = new URL('https://api.semanticscholar.org/graph/v1/paper/search');
  url.searchParams.set('query', query);
  url.searchParams.set('limit', String(Math.min(limit, 20)));
  url.searchParams.set(
    'fields',
    'title,authors,year,venue,journal,externalIds,url,openAccessPdf,abstract,citationCount'
  );
  const headers: Record<string, string> = { 'User-Agent': UA };
  if (config.semanticScholarKey) headers['x-api-key'] = config.semanticScholarKey;

  const resp = await fetch(url, { headers, signal: AbortSignal.timeout(12000) });
  if (!resp.ok) throw new Error(`SemanticScholar HTTP ${resp.status}`);
  const data = (await resp.json()) as { data?: Array<Record<string, unknown>> };
  return (data.data || []).map((it): SearchResult => {
    const ext = (it.externalIds as Record<string, string> | undefined) || {};
    const doi = normalizeDoi(ext.DOI);
    const pmid = ext.PubMed || '';
    const pmcid = ext.PubMedCentral ? (ext.PubMedCentral.startsWith('PMC') ? ext.PubMedCentral : `PMC${ext.PubMedCentral}`) : '';
    const arxiv = ext.ArXiv || '';
    const oaPdf = (it.openAccessPdf as { url?: string } | null)?.url || '';
    const journalObj = (it.journal as { name?: string; volume?: string; pages?: string } | undefined) || {};
    const authors = ((it.authors as Array<{ name?: string }>) || []).map((a) => a.name || '').filter(Boolean);
    return {
      key: doi ? `doi:${doi}` : pmid ? `pmid:${pmid}` : `s2:${String(it.paperId || '')}`,
      source: 's2',
      sources: ['s2'],
      title: String(it.title || '').trim(),
      authors,
      year: it.year ? Number(it.year) : null,
      journal: journalObj.name || String(it.venue || ''),
      volume: journalObj.volume || '',
      pages: journalObj.pages || '',
      doi,
      pmid,
      pmcid,
      arxiv_id: arxiv,
      openalex_id: '',
      s2_id: String(it.paperId || ''),
      url: String(it.url || (doi ? `https://doi.org/${doi}` : '')),
      pdf_url: oaPdf,
      abstract: String(it.abstract || ''),
      cited_by_count: it.citationCount != null ? Number(it.citationCount) : undefined,
      access_tier: oaPdf ? 'free_oa' : arxiv ? 'free_web' : 'paid_link',
    };
  });
}

export async function searchArxiv(query: string, limit: number): Promise<SearchResult[]> {
  const url = new URL('https://export.arxiv.org/api/query');
  url.searchParams.set('search_query', `all:${query}`);
  url.searchParams.set('start', '0');
  url.searchParams.set('max_results', String(Math.min(limit, 15)));

  const resp = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
  if (!resp.ok) throw new Error(`arXiv HTTP ${resp.status}`);
  const xml = await resp.text();
  const $ = cheerio.load(xml, { xmlMode: true });
  const results: SearchResult[] = [];

  $('entry').each((_, el) => {
    const entry = $(el);
    const idUrl = entry.find('id').text().trim();
    const arxivId = idUrl.replace(/^https?:\/\/arxiv\.org\/abs\//i, '').replace(/v\d+$/, '');
    const title = entry.find('title').text().replace(/\s+/g, ' ').trim();
    const abstract = entry.find('summary').text().replace(/\s+/g, ' ').trim();
    const published = entry.find('published').text().trim();
    const year = published ? Number(published.slice(0, 4)) : null;
    const authors: string[] = [];
    entry.find('author name').each((_, a) => {
      const n = $(a).text().trim();
      if (n) authors.push(n);
    });
    const pdfUrl = arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : '';
    results.push({
      key: `arxiv:${arxivId}`,
      source: 'arxiv',
      sources: ['arxiv'],
      title,
      authors,
      year: year && Number.isFinite(year) ? year : null,
      journal: 'arXiv',
      doi: '',
      pmid: '',
      pmcid: '',
      arxiv_id: arxivId,
      openalex_id: '',
      s2_id: '',
      url: idUrl,
      pdf_url: pdfUrl,
      abstract,
      access_tier: 'free_oa',
    });
  });

  return results;
}

export async function searchPapers(
  db: PaperDB,
  config: AppConfig,
  query: string,
  options: { sources?: string[]; oaOnly?: boolean; limit?: number } = {}
): Promise<{ results: SearchResult[]; errors: Record<string, string> }> {
  const sources = (options.sources && options.sources.length > 0 ? options.sources : config.defaultSources)
    .map((s) => s.toLowerCase().trim());
  const limit = options.limit || 15;
  const tasks: Array<{ name: string; promise: Promise<SearchResult[]> }> = [];

  if (sources.includes('pubmed') || sources.includes('europepmc')) {
    tasks.push({ name: 'pubmed', promise: searchEuropePMC(query, limit) });
  }
  if (sources.includes('openalex')) {
    tasks.push({ name: 'openalex', promise: searchOpenAlex(query, limit, config) });
  }
  if (sources.includes('s2') || sources.includes('semanticscholar')) {
    tasks.push({ name: 's2', promise: searchSemanticScholar(query, limit, config) });
  }
  if (sources.includes('arxiv')) {
    tasks.push({ name: 'arxiv', promise: searchArxiv(query, limit) });
  }

  const settled = await Promise.allSettled(tasks.map((t) => t.promise));
  const errors: Record<string, string> = {};
  const mergedMap = new Map<string, SearchResult>();
  const titleIndex = new Map<string, string>();

  settled.forEach((res, idx) => {
    const srcName = tasks[idx].name;
    if (res.status === 'rejected') {
      errors[srcName] = res.reason instanceof Error ? res.reason.message : String(res.reason);
      return;
    }
    for (const item of res.value) {
      const tNorm = normalizeTitle(item.title);
      const dedupKey =
        (item.doi && mergedMap.has(`doi:${item.doi}`) ? `doi:${item.doi}` : '') ||
        (item.pmid && mergedMap.has(`pmid:${item.pmid}`) ? `pmid:${item.pmid}` : '') ||
        (tNorm && titleIndex.get(tNorm)) ||
        item.key;

      const existing = mergedMap.get(dedupKey);
      if (existing) {
        if (!existing.sources.includes(item.source)) existing.sources.push(item.source);
        if (!existing.doi && item.doi) existing.doi = item.doi;
        if (!existing.pmid && item.pmid) existing.pmid = item.pmid;
        if (!existing.pmcid && item.pmcid) existing.pmcid = item.pmcid;
        if (!existing.arxiv_id && item.arxiv_id) existing.arxiv_id = item.arxiv_id;
        if (!existing.openalex_id && item.openalex_id) existing.openalex_id = item.openalex_id;
        if (!existing.s2_id && item.s2_id) existing.s2_id = item.s2_id;
        if (!existing.pdf_url && item.pdf_url) {
          existing.pdf_url = item.pdf_url;
          existing.access_tier = 'free_oa';
        }
        if (!existing.abstract && item.abstract) existing.abstract = item.abstract;
        if (!existing.journal && item.journal) existing.journal = item.journal;
        if (!existing.issn && item.issn) existing.issn = item.issn;
        if ((item.cited_by_count ?? 0) > (existing.cited_by_count ?? 0)) {
          existing.cited_by_count = item.cited_by_count;
        }
      } else {
        mergedMap.set(dedupKey, { ...item, key: dedupKey });
        if (tNorm) titleIndex.set(tNorm, dedupKey);
      }
    }
  });

  let results = Array.from(mergedMap.values());
  if (options.oaOnly) {
    results = results.filter((r) => r.access_tier === 'free_oa' || r.access_tier === 'free_web');
  }

  // Enrich with journal rank and local library membership
  for (const r of results) {
    if (r.journal) {
      r.rank = await lookupJournalRank(db, config, r.journal, r.issn);
    }
    const existing = db.findPaperByIdentifier({ doi: r.doi, pmid: r.pmid, arxiv_id: r.arxiv_id });
    if (existing) {
      r.in_library = true;
      r.library_paper_id = existing.id;
    } else {
      r.in_library = false;
    }
  }

  // Prefer OA first, then higher IF / citation count
  results.sort((a, b) => {
    const tierScore = (t: SearchResult['access_tier']) => (t === 'free_oa' ? 2 : t === 'free_web' ? 1 : 0);
    const diff = tierScore(b.access_tier) - tierScore(a.access_tier);
    if (diff !== 0) return diff;
    return (b.rank?.impact_factor ?? 0) - (a.rank?.impact_factor ?? 0) || (b.cited_by_count ?? 0) - (a.cited_by_count ?? 0);
  });

  return { results: results.slice(0, limit * 2), errors };
}

export async function runExternalMcpBridge(
  config: AppConfig,
  bridgeId: string,
  extraArgs: string[]
): Promise<{ stdout: string; stderr: string }> {
  const bridge = config.mcpBridges.find((b) => b.id === bridgeId && b.enabled);
  if (!bridge) throw new Error(`External bridge not found or disabled: ${bridgeId}`);
  const { stdout, stderr } = await execFileAsync(bridge.command, [...bridge.args, ...extraArgs], {
    timeout: 60000,
    maxBuffer: 10 * 1024 * 1024,
  });
  return { stdout, stderr };
}
