import { ArrowRightLeft, Diamond, Pencil, Play } from 'lucide-react';

const hits: Record<string, string> = {
  single: '1B', bunt_single: '1B', double: '2B', ground_rule_double: '2B',
  triple: '3B', home_run: 'HR', inside_park_hr: 'HR',
};
const outs: Record<string, string> = {
  strikeout: 'K', strikeout_looking: 'Kc', strikeout_swinging: 'Ks',
  caught_foul_tip: 'K', bunt_foul: 'K', dropped_third_strike_out: 'K',
  ground_out: 'GO', fly_out: 'FO', pop_out: 'PO', line_out: 'LO', foul_out: 'FO',
  double_play: 'DP', triple_play: 'TP', sacrifice_fly: 'SF', sacrifice_bunt: 'SH',
};
const other: Record<string, string> = {
  walk: 'BB', intentional_walk: 'IBB', hit_by_pitch: 'HBP', error: 'E', fielders_choice: 'FC',
  stolen_base: 'SB', caught_stealing: 'CS', wild_pitch: 'WP', passed_ball: 'PB', balk: 'BK',
};

export function PlayMark({ type, active }: { type: string; active: boolean }) {
  const tone = active ? 'bg-accent text-white' : hits[type] ? 'bg-emerald-50 text-emerald-800'
    : outs[type] ? 'bg-rose-50 text-rose-800' : other[type] ? 'bg-sky-50 text-sky-800'
    : 'bg-slate-100 text-slate-500';
  const Icon = type === 'substitution' ? ArrowRightLeft : type === 'adjust_score' ? Pencil : Diamond;
  return (
    <span aria-hidden="true" className={`inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${tone}`}>
      {active ? <Play size={14} fill="currentColor" /> :
        hits[type] ?? outs[type] ?? other[type] ?? <Icon size={15} />}
    </span>
  );
}

const marks: Record<string, [string, string]> = {
  ball: ['B', 'bg-emerald-100 text-emerald-900'],
  called_strike: ['L', 'bg-violet-100 text-violet-900'],
  swinging_strike: ['Sw', 'bg-rose-100 text-rose-900'],
  strike: ['S', 'bg-slate-200 text-slate-800'],
  foul: ['F', 'bg-amber-100 text-amber-900'],
  in_play: ['X', 'bg-sky-100 text-sky-900'],
};

export function PitchMark({ detail }: { detail: string }) {
  const [mark, tone] = marks[detail] ?? ['·', 'bg-slate-100 text-slate-600'];
  return <span aria-hidden="true" className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${tone}`}>{mark}</span>;
}
