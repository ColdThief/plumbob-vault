import type { ModCategory } from '../shared/types';

export interface CategoryMeta {
  id: ModCategory;
  label: string;
  shortLabel: string;
  dotCls: string;
  badgeCls: string;
  activePillCls: string;
}

export const CATEGORY_LIST: CategoryMeta[] = [
  {
    id: 'script',
    label: 'Script Mods',
    shortLabel: 'Script',
    dotCls: 'bg-sky-400',
    badgeCls: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    activePillCls: 'bg-sky-500/20 text-sky-200 border-sky-400/50',
  },
  {
    id: 'cas',
    label: 'CAS (Create-a-Sim)',
    shortLabel: 'CAS',
    dotCls: 'bg-fuchsia-400',
    badgeCls: 'bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30',
    activePillCls: 'bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-400/50',
  },
  {
    id: 'build_buy',
    label: 'Build & Buy',
    shortLabel: 'Build/Buy',
    dotCls: 'bg-amber-400',
    badgeCls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    activePillCls: 'bg-amber-500/20 text-amber-200 border-amber-400/50',
  },
  {
    id: 'animations',
    label: 'Animations & Poses',
    shortLabel: 'Animations',
    dotCls: 'bg-pink-400',
    badgeCls: 'bg-pink-500/15 text-pink-300 border-pink-500/30',
    activePillCls: 'bg-pink-500/20 text-pink-200 border-pink-400/50',
  },
  {
    id: 'gameplay',
    label: 'Gameplay & Tuning',
    shortLabel: 'Gameplay',
    dotCls: 'bg-emerald-400',
    badgeCls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    activePillCls: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50',
  },
  {
    id: 'overrides',
    label: 'Overrides & UI',
    shortLabel: 'Overrides/UI',
    dotCls: 'bg-indigo-400',
    badgeCls: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
    activePillCls: 'bg-indigo-500/20 text-indigo-200 border-indigo-400/50',
  },
  {
    id: 'other',
    label: 'Other / Uncategorized',
    shortLabel: 'Other',
    dotCls: 'bg-slate-400',
    badgeCls: 'bg-slate-800 text-slate-300 border-slate-700',
    activePillCls: 'bg-slate-700 text-slate-100 border-slate-500',
  },
];

export const CATEGORY_MAP: Record<ModCategory, CategoryMeta> = Object.fromEntries(
  CATEGORY_LIST.map((c) => [c.id, c])
) as Record<ModCategory, CategoryMeta>;
