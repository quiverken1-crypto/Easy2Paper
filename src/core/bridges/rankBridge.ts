import fs from 'node:fs';
import { normalizeJournalKey, type PaperDB } from '../db.js';
import type { AppConfig, JournalRank } from '../types.js';

export async function lookupJournalRank(
  db: PaperDB,
  config: AppConfig,
  journal: string,
  issn?: string
): Promise<JournalRank | null> {
  const cached = db.getJournalRank(journal, issn);
  if (cached) return cached;

  // Optional live lookup via easyScholar open API when SecretKey is configured
  if (config.easyScholarKey && config.easyScholarKey.trim() && journal.trim()) {
    try {
      const url = new URL('https://easyscholar.cc/open/getPublicationRank');
      url.searchParams.set('secretKey', config.easyScholarKey.trim());
      url.searchParams.set('publicationName', journal.trim());
      const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (resp.ok) {
        const json = (await resp.json()) as {
          code?: number;
          data?: { officialRank?: { all?: Record<string, string> } };
        };
        const all = json?.data?.officialRank?.all || {};
        if (Object.keys(all).length > 0) {
          const rawIf = all['sciif'] || all['jcrif'] || '';
          const parsedIf = rawIf ? Number.parseFloat(String(rawIf)) : null;
          const rawIf5 = all['sciif5'] || '';
          const parsedIf5 = rawIf5 ? Number.parseFloat(String(rawIf5)) : null;
          const jcr = String(all['sci'] || all['jcr'] || '').match(/Q[1-4]/i)?.[0]?.toUpperCase() || '';
          const casRaw = String(all['sciUp'] || all['sciBase'] || '');
          const casDiv = casRaw.match(/[1-4]区/)?.[0] || '';
          const casTop = /top/i.test(String(all['sciUpTop'] || casRaw));
          const cnParts: string[] = [];
          if (all['pku']) cnParts.push('北大核心');
          if (all['cscd']) cnParts.push('CSCD');
          if (all['cssci']) cnParts.push('CSSCI');
          if (all['sciwarn']) cnParts.push('预警');

          const rank: JournalRank = {
            norm_name: normalizeJournalKey(journal),
            display_name: journal.trim(),
            issn: issn || '',
            impact_factor: parsedIf !== null && Number.isFinite(parsedIf) ? parsedIf : null,
            if_5yr: parsedIf5 !== null && Number.isFinite(parsedIf5) ? parsedIf5 : null,
            jcr_quartile: jcr,
            cas_division: casDiv,
            cas_top: casTop,
            chinese_core: cnParts.join(' / '),
            source: 'easyscholar',
            updated_at: new Date().toISOString(),
          };
          db.upsertJournalRank(rank);
          return rank;
        }
      }
    } catch {
      // Gracefully fall back to null when API is unreachable
    }
  }
  return null;
}

export function importRankTableFromFile(db: PaperDB, filePath: string): { imported: number } {
  const raw = fs.readFileSync(filePath, 'utf-8');
  const now = new Date().toISOString();
  let imported = 0;

  if (filePath.toLowerCase().endsWith('.json')) {
    const items = JSON.parse(raw) as Array<Record<string, unknown>>;
    for (const it of items) {
      const journal = String(it.journal || it.display_name || it.name || '').trim();
      if (!journal) continue;
      const aliases = Array.isArray(it.aliases) ? it.aliases.map(String) : [];
      for (const n of [journal, ...aliases]) {
        db.upsertJournalRank({
          norm_name: normalizeJournalKey(n),
          display_name: journal,
          issn: String(it.issn || ''),
          impact_factor: it.impact_factor != null ? Number(it.impact_factor) : null,
          if_5yr: it.if_5yr != null ? Number(it.if_5yr) : null,
          jcr_quartile: String(it.jcr_quartile || ''),
          cas_division: String(it.cas_division || ''),
          cas_top: Boolean(it.cas_top),
          chinese_core: String(it.chinese_core || ''),
          source: 'imported',
          updated_at: now,
        });
        imported++;
      }
    }
    return { imported };
  }

  // CSV fallback: journal,issn,impact_factor,if_5yr,jcr_quartile,cas_division,cas_top,chinese_core
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return { imported: 0 };
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    const get = (key: string) => {
      const idx = headers.indexOf(key);
      return idx >= 0 ? cols[idx] || '' : '';
    };
    const journal = get('journal') || get('name') || get('display_name');
    if (!journal) continue;
    const rawIf = get('impact_factor') || get('if');
    const rawIf5 = get('if_5yr');
    db.upsertJournalRank({
      norm_name: normalizeJournalKey(journal),
      display_name: journal,
      issn: get('issn'),
      impact_factor: rawIf ? Number.parseFloat(rawIf) : null,
      if_5yr: rawIf5 ? Number.parseFloat(rawIf5) : null,
      jcr_quartile: get('jcr_quartile') || get('jcr'),
      cas_division: get('cas_division') || get('cas'),
      cas_top: /true|1|yes|top/i.test(get('cas_top')),
      chinese_core: get('chinese_core') || get('core'),
      source: 'imported',
      updated_at: now,
    });
    imported++;
  }
  return { imported };
}
