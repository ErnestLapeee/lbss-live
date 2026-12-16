import { useState } from 'react';
import world from '@svg-maps/world';
import { countryName, fmt, type Country } from './model';

type Shape = { id: string; name: string; path: string };
const shapes: Shape[] = world.locations;
const colors = ['#9dd6f0', '#58b3e4', '#248ac9', '#1165a4', '#153f70'];

export default function WorldMap({ data, selected, select }: {
  data: Country[]; selected: string; select: (code: string) => void;
}) {
  const [europe, setEurope] = useState(false);
  const [hover, setHover] = useState('');
  const lookup = new Map(data.map(d => [d.country, d]));
  const peak = Math.max(1, ...data.filter(d => d.country !== 'ZZ').map(d => d.views));
  const focus = lookup.get(hover || selected);
  const summary = focus
    ? countryName(focus.country) + ' · ' + fmt(focus.visits) + ' visits · ' + fmt(focus.views) + ' views'
    : 'Select a highlighted country to filter the report';
  return (
    <div className="min-w-0">
      <div className="relative overflow-hidden rounded-xl border border-sky-100 bg-[#f2f8fc]">
        <div className="absolute top-2 left-2 z-10 inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs shadow-sm">
          {['World', 'Europe'].map((name, i) => <button key={name} onClick={() => setEurope(i === 1)}
            aria-pressed={europe === Boolean(i)} className="rounded-md px-2.5 py-1 font-medium aria-pressed:bg-slate-800 aria-pressed:text-white">
            {name}
          </button>)}
        </div>
        <svg viewBox={europe ? '398 166 264 177' : world.viewBox}
          className="block aspect-[1.54] w-full" aria-label="Page views by country" role="group" onMouseLeave={() => setHover('')}>
          {shapes.map(shape => {
            const code = shape.id.toUpperCase();
            const row = lookup.get(code);
            const intensity = row ? Math.round(4 * Math.sqrt(row.views / peak)) : 0;
            const active = selected === code || hover === code;
            const description = shape.name + (row ? ' · ' + fmt(row.visits) + ' visits · ' + fmt(row.views) + ' views' : '');
            return <path key={shape.id} d={shape.path} vectorEffect="non-scaling-stroke"
              fill={row ? active ? '#0d887c' : colors[intensity] : '#d4e0ea'}
              stroke={active ? '#064e49' : 'white'} strokeWidth={active ? 1.2 : 0.6}
              role={row ? 'button' : undefined} aria-label={row ? description : undefined}
              aria-pressed={row ? selected === code : undefined}
              className={row ? 'cursor-pointer focus:fill-teal-700' : ''}
              tabIndex={row ? 0 : undefined}
              onMouseEnter={() => setHover(row ? code : '')}
              onFocus={() => setHover(row ? code : '')} onBlur={() => setHover('')}
              onClick={() => { if (row) select(code); }}
              onKeyDown={event => {
                if (row && (event.key === 'Enter' || event.key === ' ')) {
                  event.preventDefault();
                  select(code);
                }
              }}>
              <title>{description}</title>
            </path>;
          })}
        </svg>
        <p className="border-t border-sky-100 bg-white/80 px-3 py-2 text-center text-xs font-medium text-slate-700">{summary}</p>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-text-faint">
        <div className="flex items-center gap-1">
          Fewer views
          {colors.map(c => <span className="h-2 w-3 rounded-sm" key={c} style={{ backgroundColor: c }} />)}
          More
        </div>
        <span>
          <a className="underline" href="https://mapsvg.com/maps/world" target="_blank" rel="noreferrer">MapSVG</a>
          {' via '}<a className="underline" href="https://github.com/VictorCazanave/svg-maps/tree/master/packages/world" target="_blank" rel="noreferrer">SVG Maps</a>
          {' · '}<a className="underline" href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>
          {' · colours adapted'}
        </span>
      </div>
    </div>
  );
}
