import type { AccessTier } from '../types';

export function RankBadges({
  impactFactor,
  jcrQuartile,
  casDivision,
  casTop,
  chineseCore,
  accessTier,
  hasFile,
}: {
  impactFactor?: number | null;
  jcrQuartile?: string;
  casDivision?: string;
  casTop?: boolean;
  chineseCore?: string;
  accessTier?: AccessTier;
  hasFile?: boolean;
}) {
  const casStyle =
    casDivision === '1区'
      ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800'
      : casDivision === '2区'
      ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
      : casDivision === '3区'
      ? 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800'
      : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';

  const jcrStyle =
    jcrQuartile === 'Q1'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
      : jcrQuartile === 'Q2'
      ? 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800'
      : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';

  const isPendingOa = accessTier === 'free_oa' && hasFile === false;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {impactFactor != null && (
        <span className="badge-nowrap inline-flex items-center rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300">
          IF {impactFactor}
        </span>
      )}
      {casDivision && (
        <span className={`badge-nowrap inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${casStyle}`}>
          {casDivision}
          {casTop ? ' Top' : ''}
        </span>
      )}
      {jcrQuartile && (
        <span className={`badge-nowrap inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${jcrStyle}`}>
          {jcrQuartile}
        </span>
      )}
      {chineseCore && (
        <span className="badge-nowrap inline-flex items-center rounded-md border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[11px] font-medium text-violet-700 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-300">
          {chineseCore.split('/')[0].trim()}
        </span>
      )}
      {isPendingOa && (
        <span className="badge-nowrap inline-flex items-center rounded-md border border-cyan-200 bg-cyan-50 px-1.5 py-0.5 text-[11px] font-medium text-cyan-700 dark:border-cyan-800 dark:bg-cyan-950/50 dark:text-cyan-300">
          OA 待捕获
        </span>
      )}
      {accessTier === 'free_oa' && !isPendingOa && (
        <span className="badge-nowrap inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50/70 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
          OA PDF
        </span>
      )}
      {accessTier === 'free_web' && (
        <span className="badge-nowrap inline-flex items-center rounded-md border border-sky-200 bg-sky-50/70 px-1.5 py-0.5 text-[11px] font-medium text-sky-700 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300">
          网页快照
        </span>
      )}
      {accessTier === 'paid_link' && (
        <span className="badge-nowrap inline-flex items-center rounded-md border border-amber-200 bg-amber-50/70 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          仅链接
        </span>
      )}
    </div>
  );
}
