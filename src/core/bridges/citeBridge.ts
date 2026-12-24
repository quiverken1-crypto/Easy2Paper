import fs from 'node:fs';
import path from 'node:path';
import type { PaperRecord } from '../types.js';

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'in', 'on', 'for', 'to', 'and', 'or', 'with', 'by', 'from', 'as', 'at', 'is', 'are', 'be', 'via',
]);

export function detectLanguage(text: string): 'zh-CN' | 'en-US' {
  const cjkCount = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  return cjkCount >= 2 ? 'zh-CN' : 'en-US';
}

function getSurname(author: string, isChinese: boolean): string {
  const clean = author.trim();
  if (!clean) return 'anon';
  if (isChinese || /[\u4e00-\u9fff]/.test(clean)) {
    return clean.replace(/\s+/g, '');
  }
  if (clean.includes(',')) {
    return clean.split(',')[0].trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  }
  const parts = clean.split(/\s+/);
  return parts[parts.length - 1].toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getFirstKeyword(title: string): string {
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return words[0] || 'paper';
}

export function generateCiteKey(
  paper: { title: string; authors: string[]; year: number | null; journal: string; language?: 'en-US' | 'zh-CN' },
  exists: (key: string) => boolean
): string {
  const lang = paper.language || detectLanguage(`${paper.title} ${paper.journal}`);
  const yr = paper.year ? String(paper.year) : 'nodate';
  let base = '';
  if (lang === 'zh-CN') {
    const firstAuthor = paper.authors[0] ? getSurname(paper.authors[0], true) : '佚名';
    const shortJ = (paper.journal || '文献')
      .replace(/杂志$/g, '')
      .replace(/[^\u4e00-\u9fffa-zA-Z0-9]/g, '')
      .slice(0, 8);
    base = `${firstAuthor}${yr}_${shortJ || '文献'}`;
  } else {
    const author = paper.authors[0] ? getSurname(paper.authors[0], false) : 'anon';
    const word = getFirstKeyword(paper.title);
    base = `${author || 'anon'}_${word}_${yr}`;
  }

  let candidate = base;
  let suffixCode = 97; // 'a'
  let num = 2;
  while (exists(candidate)) {
    if (suffixCode <= 122) {
      candidate = `${base}${String.fromCharCode(suffixCode)}`;
      suffixCode++;
    } else {
      candidate = `${base}_${num}`;
      num++;
    }
  }
  return candidate;
}

function escapeBibValue(val: string): string {
  return (val || '')
    .replace(/\\/g, '\\\\')
    .replace(/([%&#])/g, '\\$1')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function formatAuthorsForGBT(authors: string[], isChinese: boolean): string {
  if (!authors.length) return isChinese ? '佚名' : 'Anonymous';
  const normalized = authors.map((a) => {
    const s = a.trim();
    if (isChinese || /[\u4e00-\u9fff]/.test(s)) return s;
    if (s.includes(',')) {
      const [last, first] = s.split(',').map((x) => x.trim());
      const initials = (first || '')
        .split(/[\s-]+/)
        .filter(Boolean)
        .map((p) => p[0].toUpperCase())
        .join('');
      return initials ? `${last.toUpperCase()} ${initials}` : last.toUpperCase();
    }
    const parts = s.split(/\s+/);
    if (parts.length === 1) return parts[0].toUpperCase();
    const last = parts[parts.length - 1];
    const initials = parts
      .slice(0, -1)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('');
    return initials ? `${last.toUpperCase()} ${initials}` : last.toUpperCase();
  });
  if (normalized.length > 3) {
    return `${normalized.slice(0, 3).join(', ')}, ${isChinese ? '等' : 'et al.'}`;
  }
  return normalized.join(', ');
}

function formatAuthorsForBibTeX(authors: string[]): string {
  if (!authors.length) return 'Anonymous';
  return authors.join(' and ');
}

export type CitationStyle = 'typst' | 'gbt7714' | 'bibtex' | 'apa' | 'ama' | 'ieee' | 'ris';

export function formatCitation(paper: PaperRecord, style: CitationStyle): string {
  const isZh = paper.language === 'zh-CN' || detectLanguage(`${paper.title} ${paper.journal}`) === 'zh-CN';
  const yr = paper.year ? String(paper.year) : 'n.d.';
  const volIssue =
    paper.volume && paper.issue
      ? `${paper.volume}(${paper.issue})`
      : paper.volume
      ? paper.volume
      : '';
  const pages = paper.pages || '';
  const doi = paper.doi ? paper.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '') : '';

  switch (style) {
    case 'typst':
      return `@${paper.cite_key}`;

    case 'gbt7714': {
      const auth = formatAuthorsForGBT(paper.authors, isZh).replace(/\.$/, '');
      const journalPart = paper.journal ? `${paper.journal}, ` : '';
      const viPages = [volIssue, pages].filter(Boolean).join(': ');
      const pubTail = `${journalPart}${yr}${viPages ? `, ${viPages}` : ''}.`;
      const doiTail = doi ? ` DOI: ${doi}.` : '';
      return `${auth}. ${paper.title}[J]. ${pubTail}${doiTail}`;
    }

    case 'bibtex': {
      const lines: string[] = [`@article{${paper.cite_key},`];
      lines.push(`  title = {${escapeBibValue(paper.title)}},`);
      lines.push(`  author = {${escapeBibValue(formatAuthorsForBibTeX(paper.authors))}},`);
      if (paper.journal) lines.push(`  journal = {${escapeBibValue(paper.journal)}},`);
      if (paper.volume) lines.push(`  volume = {${escapeBibValue(paper.volume)}},`);
      if (paper.issue) lines.push(`  number = {${escapeBibValue(paper.issue)}},`);
      if (pages) lines.push(`  pages = {${escapeBibValue(pages.replace(/[-–—]+/g, '--'))}},`);
      if (paper.year) lines.push(`  year = {${paper.year}},`);
      if (doi) lines.push(`  doi = {${escapeBibValue(doi)}},`);
      if (paper.url) lines.push(`  url = {${escapeBibValue(paper.url)}},`);
      if (paper.abstract) lines.push(`  abstract = {${escapeBibValue(paper.abstract)}},`);
      lines.push(`  language = {${isZh ? 'zh-CN' : 'en-US'}},`);
      const noteParts: string[] = [];
      if (paper.impact_factor != null) noteParts.push(`影响因子: ${paper.impact_factor}`);
      if (paper.if_5yr != null) noteParts.push(`5年影响因子: ${paper.if_5yr}`);
      if (paper.cas_division) noteParts.push(`中科院分区: ${paper.cas_division}${paper.cas_top ? ' Top' : ''}`);
      if (paper.jcr_quartile) noteParts.push(`JCR: ${paper.jcr_quartile}`);
      if (paper.chinese_core) noteParts.push(paper.chinese_core);
      if (noteParts.length > 0) lines.push(`  note = {${noteParts.map((s) => escapeBibValue(s)).join('\n')}},`);
      if (paper.tags.length > 0) lines.push(`  keywords = {${escapeBibValue(paper.tags.join(', '))}},`);
      if (paper.file_rel) lines.push(`  file = {${escapeBibValue(paper.file_rel)}},`);
      lines.push('}');
      return lines.join('\n');
    }

    case 'apa': {
      const auth = paper.authors.length > 0 ? paper.authors.join(', ') : 'Anonymous';
      const j = paper.journal ? ` *${paper.journal}*` : '';
      const v = paper.volume ? `, *${paper.volume}*` : '';
      const iss = paper.issue ? `(${paper.issue})` : '';
      const p = pages ? `, ${pages}` : '';
      const d = doi ? ` https://doi.org/${doi}` : '';
      return `${auth} (${yr}). ${paper.title}.${j}${v}${iss}${p}.${d}`.trim();
    }

    case 'ama': {
      const auth = formatAuthorsForGBT(paper.authors, isZh).replace(/\.$/, '');
      const j = paper.journal ? ` ${paper.journal}.` : '';
      const vi = paper.volume ? ` ${paper.volume}` : '';
      const iss = paper.issue ? `(${paper.issue})` : '';
      const p = pages ? `:${pages}` : '';
      const d = doi ? ` doi:${doi}` : '';
      return `${auth}. ${paper.title}.${j} ${yr};${vi}${iss}${p}.${d}`.replace(/\s+/g, ' ').trim();
    }

    case 'ieee': {
      const auth = paper.authors.length > 3 ? `${paper.authors[0]} et al.` : paper.authors.join(', ') || 'Anonymous';
      const parts = [
        `${auth},`,
        `"${paper.title},"`,
        paper.journal ? `${paper.journal},` : '',
        paper.volume ? `vol. ${paper.volume},` : '',
        paper.issue ? `no. ${paper.issue},` : '',
        pages ? `pp. ${pages},` : '',
        `${yr}.`,
        doi ? `doi: ${doi}.` : '',
      ].filter(Boolean);
      return parts.join(' ');
    }

    case 'ris': {
      const lines = ['TY  - JOUR', `TI  - ${paper.title}`];
      for (const a of paper.authors) lines.push(`AU  - ${a}`);
      if (paper.journal) lines.push(`JO  - ${paper.journal}`);
      if (paper.year) lines.push(`PY  - ${paper.year}`);
      if (paper.volume) lines.push(`VL  - ${paper.volume}`);
      if (paper.issue) lines.push(`IS  - ${paper.issue}`);
      if (pages) {
        const [sp, ep] = pages.split(/[-–—]+/);
        if (sp) lines.push(`SP  - ${sp.trim()}`);
        if (ep) lines.push(`EP  - ${ep.trim()}`);
      }
      if (doi) lines.push(`DO  - ${doi}`);
      if (paper.abstract) lines.push(`AB  - ${paper.abstract}`);
      lines.push('ER  - ');
      return lines.join('\n');
    }
  }
}

export function exportAllCitations(paper: PaperRecord): Record<CitationStyle, string> {
  return {
    typst: formatCitation(paper, 'typst'),
    gbt7714: formatCitation(paper, 'gbt7714'),
    bibtex: formatCitation(paper, 'bibtex'),
    apa: formatCitation(paper, 'apa'),
    ama: formatCitation(paper, 'ama'),
    ieee: formatCitation(paper, 'ieee'),
    ris: formatCitation(paper, 'ris'),
  };
}

export function generateBibTeXFile(papers: PaperRecord[]): string {
  const header = `% Generated by Easy2Paper (${new Date().toISOString()})\n% Compatible with WMU Typst bilingual-bibliography.typ & gb-t-7714-2015-numeric1.csl\n\n`;
  return header + papers.map((p) => formatCitation(p, 'bibtex')).join('\n\n') + '\n';
}

export function syncBibToPaths(
  papers: PaperRecord[],
  defaultExportPath: string,
  extraTargetPath?: string
): { primaryPath: string; targetPath: string; count: number } {
  const content = generateBibTeXFile(papers);
  fs.mkdirSync(path.dirname(defaultExportPath), { recursive: true });
  fs.writeFileSync(defaultExportPath, content, 'utf-8');

  let syncedTarget = '';
  if (extraTargetPath && extraTargetPath.trim()) {
    const resolved = path.resolve(extraTargetPath.trim());
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, content, 'utf-8');
    syncedTarget = resolved;
  }
  return { primaryPath: defaultExportPath, targetPath: syncedTarget, count: papers.length };
}
