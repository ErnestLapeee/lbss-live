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
    <div className="pb-4 text-white">
      {(['Pitchers', 'Hitters'] as const).map((group) => {
        const pitching = group === 'Pitchers';
        const rows = Object.entries(pitching ? pitchers : hitters)
          .sort((a, b) => b[1].total - a[1].total);
        if (!rows.length) return null;
        return (
          <section key={group} aria-label={group}>
            <div className="book-rates book-columns">
              <h3>{group}</h3>
              <abbr title="Classified pitches / all pitches">Pitches</abbr>
              <abbr title="Misses per swing">Whiff</abbr>
              <span>{pitching ? 'SwStr' : 'Swing'}</span>
              <span>{pitching ? 'Called' : 'Take'}</span>
              <abbr title="Strikeouts looking / swinging">KL / KS</abbr>
            </div>
            {rows.map(([id, line]) => {
              const known = line.swings + line.takes;
              return <details className="book-player" key={id}>
                <summary className="book-rates">
                  <strong>{playerName(Number(id))}</strong>
                  <span>{known}/{line.total}</span>
                  <span>{rate(line.misses, line.swings)}</span>
                  <span>{rate(pitching ? line.misses : line.swings, known)}</span>
                  <span>{rate(pitching ? line.called : line.takes, known)}</span>
                  <span>{line.lookingK} / {line.swingingK}</span>
                </summary>
                <p className="book-note">{line.swings} swings · {line.misses} misses · {line.takes} takes · {line.called} called strikes · {line.total - known} unclassified</p>
              </details>;
            })}
          </section>
        );
      })}
      <p className="book-note">
        Pitches shows classified pitches out of all pitches. Whiff is misses per swing.
        Swinging strikes (SwStr), called strikes, swings and takes use classified pitches.
        KL and KS count recorded strikeouts looking and swinging. Select a player for the counts.
      </p>
    </div>
  );
}
