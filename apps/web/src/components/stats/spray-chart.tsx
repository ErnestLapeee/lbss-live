'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { useI18n } from '@/lib/i18n/locale-context';
import {
  SPRAY_VIEW,
  ballLabel,
  buildTrajectory,
  fieldToScreen,
  isPlottable,
  markerShape,
  markerSize,
  pointsToPath,
  resultColor,
  sprayHitDetail,
  sprayResult,
  type BallTrajectory,
  type SprayChartHit,
} from './spray-chart-geometry';

export type { SprayChartHit } from './spray-chart-geometry';

interface SprayChartProps {
  hits: SprayChartHit[];
  width?: number;
  height?: number;
  compact?: boolean;
  showLegend?: boolean;
  onSelect?: (index: number | null) => void;
}

const SprayChart3D = dynamic(
  () => import('./spray-chart-3d').then((m) => m.SprayChart3D),
  {
    ssr: false,
    loading: () => (
      <div className="mx-auto aspect-[3/2] w-full max-w-4xl rounded-2xl border border-border/70 bg-[#eef3f8]" />
    ),
  },
);

function supportsWebGL(): boolean {
  if (typeof document === 'undefined') return true;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

export function SprayChart(props: SprayChartProps) {
  const { hits, compact = false } = props;
  const { messages: m } = useI18n();
  const [flat, setFlat] = useState(compact);
  const [selected, setSelected] = useState<number | null>(null);

  useEffect(() => {
    setFlat(compact || !supportsWebGL());
  }, [compact]);

  useEffect(() => {
    setSelected(null);
  }, [hits]);

  if (hits.length === 0 && !compact) {
    return (
      <div className="flex items-center justify-center py-8 text-sm text-[#999]">
        {m.spray.empty}
      </div>
    );
  }

  const chosen = selected != null ? hits[selected] : null;
  const chart = !flat
    ? <SprayChart3D {...props} onSelect={compact ? undefined : setSelected} />
    : <SprayChartFlat {...props} onSelect={compact ? undefined : setSelected} />;

  return (
    <div>
      {chart}
      {chosen && !compact ? <SprayHitCard hit={chosen} onClose={() => setSelected(null)} /> : null}
    </div>
  );
}

function SprayHitCard({ hit, onClose }: { hit: SprayChartHit; onClose: () => void }) {
  const { locale, messages: m } = useI18n();
  const detail = sprayHitDetail(hit, locale);
  return (
    <div className="mx-auto mt-3 max-w-4xl rounded-xl border border-border bg-surface px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-text">{detail.title}</p>
          {detail.lines.map((line, index) => (
            <p key={`${index}-${line}`} className="text-sm text-text-muted">{line}</p>
          ))}
        </div>
        <button type="button" onClick={onClose} className="text-xs font-medium text-text-muted hover:text-text">
          {m.spray.close}
        </button>
      </div>
      {hit.gameId != null ? (
        <Link href={`/games/${hit.gameId}/live`} className="mt-2 inline-block text-sm font-medium text-accent hover:text-accent-light">
          {m.spray.openGame}
        </Link>
      ) : null}
    </div>
  );
}

const DRAW_ORDER: Record<BallTrajectory['kind'], number> = {
  ground: 0,
  line: 1,
  fly: 2,
  pop: 3,
};

function pathStyle(kind: BallTrajectory['kind'], compact: boolean) {
  const shrink = compact ? 0.8 : 1;
  if (kind === 'ground') {
    return { width: 1.15 * shrink, opacity: 0.9, dash: '2.5 1.6', core: false };
  }
  if (kind === 'line') {
    return { width: 1.05 * shrink, opacity: 0.95, dash: undefined, core: true };
  }
  if (kind === 'pop') {
    return { width: 1.2 * shrink, opacity: 0.93, dash: undefined, core: false };
  }
  return { width: 1.35 * shrink, opacity: 0.9, dash: undefined, core: false };
}

function LegendSwatch({ kind }: { kind: 'fly' | 'pop' | 'line' | 'ground' }) {
  const d = kind === 'fly'
    ? 'M1 12 Q 11 0 21 12'
    : kind === 'pop'
      ? 'M2 12 Q 8 0 14 12'
      : kind === 'line'
        ? 'M1 11 Q 11 7 21 11'
        : 'M1 11 H 21';
  return (
    <svg width="22" height="14" viewBox="0 0 22 14" aria-hidden="true" className="shrink-0">
      <path
        d={d}
        fill="none"
        stroke="#64748b"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeDasharray={kind === 'ground' ? '2.2 1.4' : undefined}
      />
    </svg>
  );
}

function SprayChartFlat({ hits, width = 720, height = 480, compact = false, showLegend = true, onSelect }: SprayChartProps) {
  const { messages: m } = useI18n();
  const skyId = `spray-sky-${useId().replace(/:/g, '')}`;

  if (hits.length === 0 && !compact) {
    return (
      <div className="flex items-center justify-center text-sm text-[#999] py-8">
        {m.spray.empty}
      </div>
    );
  }

  const hitsCount = hits.filter((hit) => sprayResult(hit.eventType) === 'hit').length;
  const outsCount = hits.filter((hit) => sprayResult(hit.eventType) === 'out').length;
  const errorsCount = hits.filter((hit) => sprayResult(hit.eventType) === 'error').length;

  const plotted = hits
    .map((hit, index) => ({ hit, index, label: ballLabel(hit) }))
    .filter(({ hit }) => isPlottable(hit));

  const trajectories = plotted
    .map((row) => ({ ...row, trajectory: buildTrajectory(row.hit, compact) }))
    .filter((row): row is typeof row & { trajectory: BallTrajectory } => row.trajectory != null)
    .sort((a, b) => DRAW_ORDER[a.trajectory.kind] - DRAW_ORDER[b.trajectory.kind] || a.index - b.index);

  const plate = [fieldToScreen(150, 180), fieldToScreen(147, 184), fieldToScreen(150, 188), fieldToScreen(153, 184)];
  const platePath = `${pointsToPath(plate)} Z`;

  return (
    <div>
      <svg
        viewBox={`0 ${SPRAY_VIEW.originY} ${SPRAY_VIEW.width} ${SPRAY_VIEW.height}`}
        width={width}
        height={height}
        aria-label="Spray chart. Each batted ball is a path from home plate to where it landed."
        className="h-auto w-full max-w-4xl mx-auto overflow-hidden rounded-2xl border border-border/70 bg-white"
      >
        <defs>
          <linearGradient id={skyId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#e8f1f8" />
            <stop offset="32%" stopColor="#f5f8fb" />
            <stop offset="62%" stopColor="#f8fafc" />
            <stop offset="100%" stopColor="#f8fafc" />
          </linearGradient>
        </defs>
        <rect x="0" y={SPRAY_VIEW.originY} width={SPRAY_VIEW.width} height={SPRAY_VIEW.height} fill={`url(#${skyId})`} />

        <g transform={`translate(0 ${SPRAY_VIEW.offsetY}) scale(1 ${SPRAY_VIEW.scaleY})`}>
          <path d="M 45,78 Q 150,-20 255,78 L 202,130 L 150,78 L 98,130 Z" fill="#3fa45f" />
          <path d="M 64,86 Q 150,6 236,86" fill="none" stroke="#2f8a50" strokeWidth="1" opacity="0.45" />
          <path d="M 82,96 Q 150,30 218,96" fill="none" stroke="#2f8a50" strokeWidth="1" opacity="0.35" />
          <path d="M 102,108 Q 150,54 198,108" fill="none" stroke="#2f8a50" strokeWidth="1" opacity="0.3" />
          <polygon points="150,78 202,130 150,182 98,130" fill="#c98545" />
          <path d="M 150,182 Q 150,138 150,78" stroke="#9b6634" strokeWidth="0.8" strokeDasharray="3 4" opacity="0.45" fill="none" />
          <circle cx="150" cy="130" r="10" fill="#3fa45f" />
          <rect x="147" y="129" width="6" height="2" rx="1" fill="#f8fafc" opacity="0.8" />
          <line x1="150" y1="182" x2="202" y2="130" stroke="#f8fafc" strokeWidth="0.9" opacity="0.85" />
          <line x1="150" y1="182" x2="98" y2="130" stroke="#f8fafc" strokeWidth="0.9" opacity="0.85" />
          <line x1="98" y1="130" x2="150" y2="78" stroke="#f8fafc" strokeWidth="0.9" opacity="0.7" />
          <line x1="202" y1="130" x2="150" y2="78" stroke="#f8fafc" strokeWidth="0.9" opacity="0.7" />
          <line x1="150" y1="182" x2="45" y2="78" stroke="#64748b" strokeWidth="0.7" opacity="0.28" />
          <line x1="150" y1="182" x2="255" y2="78" stroke="#64748b" strokeWidth="0.7" opacity="0.28" />
          <path d="M 46,77 Q 150,-18 254,77" fill="none" stroke="#64748b" strokeWidth="2.2" opacity="0.22" />
          <rect x="147" y="76" width="6" height="6" rx="0.5" transform="rotate(45 150 79)" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="0.5" />
          <rect x="199" y="128" width="6" height="6" rx="0.5" transform="rotate(45 202 131)" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="0.5" />
          <rect x="95" y="128" width="6" height="6" rx="0.5" transform="rotate(45 98 131)" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="0.5" />
          <polygon points="150,180 147,184 150,188 153,184" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="0.5" />
        </g>

        {trajectories.map(({ index, hit, trajectory, label }) => {
          if (trajectory.kind === 'ground') return null;
          return (
            <path
              key={`shadow-${index}`}
              d={pointsToPath(trajectory.ground)}
              fill="none"
              stroke={resultColor(sprayResult(hit.eventType))}
              strokeWidth={compact ? 0.45 : 0.55}
              strokeLinecap="round"
              strokeDasharray="1.15 1.7"
              opacity="0.25"
            >
              <title>{label}</title>
            </path>
          );
        })}

        {trajectories.map(({ index, hit, trajectory, label }) => {
          const style = pathStyle(trajectory.kind, compact);
          const color = resultColor(sprayResult(hit.eventType));
          const d = pointsToPath(trajectory.air);
          return (
            <g key={`path-${index}`}>
              <path
                d={d}
                fill="none"
                stroke="#0f172a"
                strokeWidth={style.width + 0.65}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={style.dash}
                opacity="0.2"
              />
              <path
                d={d}
                fill="none"
                stroke="transparent"
                strokeWidth={style.width + 8}
                strokeLinecap="round"
                className={onSelect ? 'cursor-pointer' : undefined}
                onClick={() => onSelect?.(index)}
              />
              <path
                d={d}
                fill="none"
                stroke={color}
                strokeWidth={style.width}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={style.dash}
                opacity={style.opacity}
                className={onSelect ? 'cursor-pointer' : undefined}
                onClick={() => onSelect?.(index)}
              >
                <title>{label}</title>
              </path>
              {style.core ? (
                <path
                  d={d}
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth={0.32}
                  strokeLinecap="round"
                  opacity="0.65"
                />
              ) : null}
            </g>
          );
        })}

        <path d={platePath} fill="#f8fafc" stroke="#cbd5e1" strokeWidth="0.55" />

        {plotted.map(({ hit, index, label }) => {
          const point = fieldToScreen(hit.hitLocationX, hit.hitLocationY);
          const color = resultColor(sprayResult(hit.eventType));
          const shape = markerShape(hit.hitType);
          const size = markerSize(hit.hitHardness, compact);
          if (shape === 'square') {
            return (
              <rect
                key={`mark-${index}`}
                x={point.x - size}
                y={point.y - size}
                width={size * 2}
                height={size * 2}
                fill={color}
                stroke="#0f172a"
                strokeWidth="0.35"
                className={onSelect ? 'cursor-pointer' : undefined}
                onClick={() => onSelect?.(index)}
              >
                <title>{label}</title>
              </rect>
            );
          }
          if (shape === 'diamond') {
            return (
              <rect
                key={`mark-${index}`}
                x={point.x - size}
                y={point.y - size}
                width={size * 2}
                height={size * 2}
                fill={color}
                stroke="#0f172a"
                strokeWidth="0.35"
                transform={`rotate(45 ${point.x} ${point.y})`}
                className={onSelect ? 'cursor-pointer' : undefined}
                onClick={() => onSelect?.(index)}
              >
                <title>{label}</title>
              </rect>
            );
          }
          return (
            <circle
              key={`mark-${index}`}
              cx={point.x}
              cy={point.y}
              r={size}
              fill={color}
              stroke="#0f172a"
              strokeWidth="0.32"
              className={onSelect ? 'cursor-pointer' : undefined}
              onClick={() => onSelect?.(index)}
            >
              <title>{label}</title>
            </circle>
          );
        })}
      </svg>

      {showLegend && !compact && (
        <div className="mt-3 space-y-1">
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[10px] text-text-muted">
            <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-green-500" /> {m.spray.hit} ({hitsCount})</span>
            <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-red-500" /> {m.spray.out} ({outsCount})</span>
            <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-blue-500" /> {m.spray.error} ({errorsCount})</span>
            <span className="flex items-center gap-1"><LegendSwatch kind="fly" /><span className="inline-block h-2 w-2 rounded-full bg-[#888]" /> {m.spray.fly}</span>
            <span className="flex items-center gap-1"><LegendSwatch kind="pop" /><span className="inline-block h-2 w-2 rounded-full bg-[#888]" /> {m.spray.pop}</span>
            <span className="flex items-center gap-1"><LegendSwatch kind="line" /><span className="inline-block h-2 w-2 rotate-45 bg-[#888]" /> {m.spray.line}</span>
            <span className="flex items-center gap-1"><LegendSwatch kind="ground" /><span className="inline-block h-2 w-2 bg-[#888]" /> {m.spray.ground}</span>
          </div>
          <p className="text-center text-[10px] text-text-muted">
            {m.spray.paths}
          </p>
        </div>
      )}
    </div>
  );
}
