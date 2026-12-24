import type { PaperDB } from '../db.js';
import type { AppConfig, CitationGraph, GraphNode, PaperRecord } from '../types.js';
import { lookupJournalRank } from './rankBridge.js';

const UA = 'Easy2Paper/0.1 (Citation Graph Bridge)';

function openAlexWorkToNode(
  w: Record<string, unknown>,
  relation: 'parent' | 'child',
  db: PaperDB
): GraphNode {
  const oaId = String(w.id || '').replace('https://openalex.org/', '');
  const doi = String(w.doi || '').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').toLowerCase();
  const authors = ((w.authorships as Array<{ author?: { display_name?: string } }>) || [])
    .map((a) => a.author?.display_name || '')
    .filter(Boolean)
    .slice(0, 5);
  const loc = (w.best_oa_location as Record<string, unknown> | null) || null;
  const primary = (w.primary_location as Record<string, unknown> | null) || null;
  const src = ((primary?.source || loc?.source) as Record<string, unknown> | undefined) || {};
  const journal = String(src.display_name || '');
  const rank = journal ? db.getJournalRank(journal) : null;
  const inLib = db.findPaperByIdentifier({ doi });

  return {
    key: oaId || doi || String(w.title || '').slice(0, 40),
    title: String(w.title || w.display_name || 'Untitled').trim(),
    authors,
    year: w.publication_year ? Number(w.publication_year) : null,
    journal,
    doi,
    openalex_id: oaId,
    s2_id: '',
    url: String(loc?.landing_page_url || primary?.landing_page_url || (doi ? `https://doi.org/${doi}` : '')),
    pdf_url: String(loc?.pdf_url || ''),
    cited_by_count: w.cited_by_count != null ? Number(w.cited_by_count) : undefined,
    relation,
    in_library: Boolean(inLib),
    library_paper_id: inLib?.id,
    impact_factor: rank?.impact_factor ?? null,
    jcr_quartile: rank?.jcr_quartile || '',
    cas_division: rank?.cas_division || '',
  };
}

export async function fetchCitationGraph(
  db: PaperDB,
  config: AppConfig,
  paper: PaperRecord,
  limit = 16
): Promise<CitationGraph> {
  const center: GraphNode = {
    key: paper.openalex_id || paper.doi || paper.id,
    title: paper.title,
    authors: paper.authors,
    year: paper.year,
    journal: paper.journal,
    doi: paper.doi,
    openalex_id: paper.openalex_id,
    s2_id: paper.s2_id,
    url: paper.url,
    pdf_url: paper.pdf_url,
    relation: 'center',
    in_library: true,
    library_paper_id: paper.id,
    impact_factor: paper.impact_factor,
    jcr_quartile: paper.jcr_quartile,
    cas_division: paper.cas_division,
  };

  // Resolve OpenAlex work ID
  let oaWork: Record<string, unknown> | null = null;
  try {
    let endpoint = '';
    if (paper.openalex_id) {
      endpoint = `https://api.openalex.org/works/${encodeURIComponent(paper.openalex_id)}`;
    } else if (paper.doi) {
      endpoint = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(paper.doi)}`;
    } else if (paper.pmid) {
      endpoint = `https://api.openalex.org/works/pmid:${encodeURIComponent(paper.pmid)}`;
    } else if (paper.title) {
      const searchUrl = new URL('https://api.openalex.org/works');
      searchUrl.searchParams.set('search', paper.title);
      searchUrl.searchParams.set('per-page', '1');
      if (config.userEmail) searchUrl.searchParams.set('mailto', config.userEmail);
      const r = await fetch(searchUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        const d = (await r.json()) as { results?: Array<Record<string, unknown>> };
        oaWork = d.results?.[0] || null;
      }
    }

    if (!oaWork && endpoint) {
      const u = new URL(endpoint);
      if (config.userEmail) u.searchParams.set('mailto', config.userEmail);
      if (config.openAlexApiKey) u.searchParams.set('api_key', config.openAlexApiKey);
      const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
      if (r.ok) oaWork = (await r.json()) as Record<string, unknown>;
    }
  } catch {
    oaWork = null;
  }

  if (oaWork) {
    const oaId = String(oaWork.id || '').replace('https://openalex.org/', '');
    center.openalex_id = oaId;
    if (!paper.openalex_id && oaId) {
      db.updatePaper(paper.id, { openalex_id: oaId });
    }

    const refIds = ((oaWork.referenced_works as string[]) || [])
      .map((r) => r.replace('https://openalex.org/', ''))
      .filter(Boolean)
      .slice(0, limit);

    const [parentsResp, childrenResp] = await Promise.allSettled([
      (async () => {
        if (refIds.length === 0) return [] as GraphNode[];
        const u = new URL('https://api.openalex.org/works');
        u.searchParams.set('filter', `openalex:${refIds.join('|')}`);
        u.searchParams.set('per-page', String(limit));
        u.searchParams.set('sort', 'cited_by_count:desc');
        if (config.userEmail) u.searchParams.set('mailto', config.userEmail);
        const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
        if (!r.ok) return [] as GraphNode[];
        const j = (await r.json()) as { results?: Array<Record<string, unknown>> };
        return (j.results || []).map((w) => openAlexWorkToNode(w, 'parent', db));
      })(),
      (async () => {
        if (!oaId) return [] as GraphNode[];
        const u = new URL('https://api.openalex.org/works');
        u.searchParams.set('filter', `cites:${oaId}`);
        u.searchParams.set('per-page', String(limit));
        u.searchParams.set('sort', 'cited_by_count:desc');
        if (config.userEmail) u.searchParams.set('mailto', config.userEmail);
        const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
        if (!r.ok) return [] as GraphNode[];
        const j = (await r.json()) as { results?: Array<Record<string, unknown>> };
        return (j.results || []).map((w) => openAlexWorkToNode(w, 'child', db));
      })(),
    ]);

    const parents = parentsResp.status === 'fulfilled' ? parentsResp.value : [];
    const children = childrenResp.status === 'fulfilled' ? childrenResp.value : [];

    // Enrich missing ranks gently via offline cache
    for (const node of [...parents, ...children]) {
      if (node.journal && node.impact_factor == null) {
        const rk = await lookupJournalRank(db, config, node.journal);
        if (rk) {
          node.impact_factor = rk.impact_factor;
          node.jcr_quartile = rk.jcr_quartile;
          node.cas_division = rk.cas_division;
        }
      }
    }

    db.saveCitationEdges(
      paper.id,
      'parent',
      parents.map((p) => ({ target_key: p.key, meta: p as unknown as Record<string, unknown> }))
    );
    db.saveCitationEdges(
      paper.id,
      'child',
      children.map((c) => ({ target_key: c.key, meta: c as unknown as Record<string, unknown> }))
    );

    const edges = [
      ...parents.map((p) => ({ source: center.key, target: p.key, direction: 'parent' as const })),
      ...children.map((c) => ({ source: c.key, target: center.key, direction: 'child' as const })),
    ];
    return { center, parents, children, edges, source: 'openalex' };
  }

  // Fallback to cached edges if offline / not indexed
  const cached = db.getCitationEdges(paper.id);
  const parents = cached.filter((e) => e.direction === 'parent').map((e) => e.meta as unknown as GraphNode);
  const children = cached.filter((e) => e.direction === 'child').map((e) => e.meta as unknown as GraphNode);
  return {
    center,
    parents,
    children,
    edges: [
      ...parents.map((p) => ({ source: center.key, target: p.key, direction: 'parent' as const })),
      ...children.map((c) => ({ source: c.key, target: center.key, direction: 'child' as const })),
    ],
    source: cached.length > 0 ? 'cache' : 'none',
  };
}
