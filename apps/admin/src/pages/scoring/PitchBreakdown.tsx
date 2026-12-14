import type { PitchLines } from '@/lib/pitch-stats';

interface Props {
  pitchers: PitchLines;
  hitters: PitchLines;
  playerName: (id: number) => string;
}

function rate(count: number, total: number) {
  return total ? `${(count / total * 100).toFixed(1)}%` : '—';
}

export function PitchBreakdown({ pitchers, hitters, playerName }: Props) {
  if (!Object.keys(pitchers).length && !Object.keys(hitters).length) {
    return <p className="p-6 text-center text-sm text-white/65">No pitches recorded yet.</p>;
  }

  return (
    <div className="space-y-5 p-3 text-white sm:p-4">
      {(['Pitchers', 'Hitters'] as const).map((group) => {
        const pitching = group === 'Pitchers';
        const rows = Object.entries(pitching ? pitchers : hitters);
        if (!rows.length) return null;
        return (
          <section key={group} className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-sky-200">{group}</h3>
            {rows.map(([id, line]) => {
              const known = line.swings + line.takes;
              const numbers = pitching ? [
                ['Whiff', rate(line.misses, line.swings), `${line.misses} / ${line.swings} swings`],
                ['Swinging strike', rate(line.misses, known), `${line.misses} misses`],
                ['Called strike', rate(line.called, known), `${line.called} called`],
              ] : [
                ['Swing', rate(line.swings, known), `${line.swings} swings`],
                ['Take', rate(line.takes, known), `${line.takes} takes`],
                ['Whiff', rate(line.misses, line.swings), `${line.misses} misses`],
              ];
              return (
                <article key={id} className="rounded-xl border border-white/10 bg-white/[0.04] p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <h4 className="text-sm font-bold">{playerName(Number(id))}</h4>
                    <span className="text-xs tabular-nums text-white/65">{known} of {line.total} pitches classified</span>
                  </div>
                  <dl className="my-3 grid grid-cols-3 gap-1 border-y border-white/10 py-2 tabular-nums">
                    {numbers.map(([label, value, note]) => (
                      <div key={label} className="flex flex-col">
                        <dt className="text-[11px] leading-tight text-white/70">{label}</dt>
                        <dd className="mt-auto text-lg font-bold">{value}</dd>
                        <dd className="text-[11px] text-white/60">{note}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold">
                    <span className="text-violet-200">K looking · {line.lookingK}</span>
                    <span className="text-rose-200">K swinging · {line.swingingK}</span>
                  </div>
                </article>
              );
            })}
          </section>
        );
      })}
      <p className="text-xs leading-relaxed text-white/65">
        Whiff rate counts misses per swing. Other rates use pitches with a known swing or take.
        Fouls and balls in play count as swings. Strikeout splits include only explicit looking and swinging results.
      </p>
    </div>
  );
}
