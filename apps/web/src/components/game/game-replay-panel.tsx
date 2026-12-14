'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Pause, Play, RotateCcw, SkipBack, SkipForward } from 'lucide-react';
import { GameReplay3D } from './game-replay-3d';
import { type ReplayPlay } from './game-replay';
import { advanceReplay, findReplayEvent, reconcileReplay, replayPosition, type ReplayFrame, type ReplayPosition } from './game-replay-clock';
import { fill, halfFull } from '@/lib/i18n/format';
import { useI18n } from '@/lib/i18n/locale-context';
import { findReplayRow, scrollReplayRowIntoList } from './game-replay-scroll';

export interface ReplayCursor {
  playId: string;
  eventId: number;
}

interface GameReplayPanelProps {
  plays: ReplayPlay[];
  jumpEventId: number | null;
  jumpNonce: number;
  onActiveChange: (cursor: ReplayCursor | null) => void;
  listRef: RefObject<HTMLDivElement | null>;
}

const button = 'inline-flex size-11 shrink-0 items-center justify-center rounded-full text-slate-100 transition-colors hover:bg-white/10 focus-visible:outline-sky-300 disabled:cursor-not-allowed disabled:opacity-30';

export function GameReplayPanel({ plays, jumpEventId, jumpNonce, onActiveChange, listRef }: GameReplayPanelProps) {
  const { locale, messages: m } = useI18n();
  const [cursor, setCursor] = useState(() => replayPosition());
  const { index, beat: beatIndex, finished } = cursor;
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [follow, setFollow] = useState(true);
  const playsRef = useRef(plays);
  const clock = useRef(cursor);
  const frame = useRef<ReplayFrame>({ beat: null, elapsed: 0 });
  const invalidateField = useRef<(() => void) | null>(null);
  const handledJump = useRef(0);

  const publish = useCallback((next: ReplayPosition) => {
    const previous = clock.current;
    clock.current = next;
    frame.current = { beat: playsRef.current[next.index]?.beats[next.beat] ?? null, elapsed: next.elapsed };
    invalidateField.current?.();
    if (previous.index !== next.index || previous.beat !== next.beat || previous.finished !== next.finished) {
      setCursor(next);
    }
  }, []);

  useLayoutEffect(() => {
    const previous = playsRef.current;
    playsRef.current = plays;
    publish(plays === previous ? clock.current : reconcileReplay(previous, plays, clock.current));
    if (!plays.length) setPlaying(false);
    if (jumpNonce && jumpNonce !== handledJump.current && jumpEventId != null) {
      const target = findReplayEvent(plays, jumpEventId);
      if (target) {
        handledJump.current = jumpNonce;
        publish(target);
        setPlaying(true);
      }
    }
  }, [plays, jumpNonce, jumpEventId, publish]);

  useEffect(() => {
    if (!playing) return;
    let request = 0;
    let last: number | null = null;
    const resetTime = () => { last = null; };
    const tick = (now: number) => {
      const dt = last == null ? 0 : Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!document.hidden && dt > 0) {
        const next = advanceReplay(playsRef.current, clock.current, dt * speed);
        publish(next);
        if (next.finished) {
          setPlaying(false);
          return;
        }
      }
      request = requestAnimationFrame(tick);
    };
    document.addEventListener('visibilitychange', resetTime);
    request = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(request);
      document.removeEventListener('visibilitychange', resetTime);
    };
  }, [playing, speed, publish]);

  const play = plays[index] ?? null;
  const beat = play?.beats[beatIndex] ?? play?.beats[0] ?? null;
  const playId = play?.id;
  const eventId = beat?.eventId;
  useLayoutEffect(() => {
    onActiveChange(playId != null && eventId != null ? { playId, eventId } : null);
  }, [playId, eventId, onActiveChange]);

  useLayoutEffect(() => {
    if (!follow || playId == null || eventId == null) return;
    const list = listRef.current;
    if (!list) return;
    const reveal = () => {
      const row = findReplayRow(list, eventId, playId);
      if (row) scrollReplayRowIntoList(list, row);
    };
    reveal();
    const observer = new MutationObserver(() => reveal());
    observer.observe(list, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [follow, playId, eventId, listRef]);

  const go = (delta: number) => {
    const next = Math.max(0, Math.min(plays.length - 1, clock.current.index + delta));
    if (next !== clock.current.index) publish(replayPosition(next));
  };

  const toggle = () => {
    if (finished) publish(replayPosition());
    setPlaying(!playing);
  };

  if (plays.length === 0) {
    return <p className="p-5 text-sm text-text-muted">{m.replay.empty}</p>;
  }

  const counter = fill(m.replay.counter, { n: Math.min(index + 1, plays.length), total: plays.length });
  const action = playing ? m.replay.pauseAria : finished ? m.replay.restartAria : m.replay.playAria;
  const ActionIcon = playing ? Pause : finished ? RotateCcw : Play;
  const caption = beat?.caption || play?.title;
  const batter = beat?.ball.type === 'pitch' && beat.batterStays ? beat.batter?.name : null;

  return (
    <section aria-label={m.game.replay} className="min-w-0 overflow-hidden rounded-xl bg-[#102339] text-white shadow-sm ring-1 ring-slate-900/10">
      <GameReplay3D
        frame={frame}
        invalidateRef={invalidateField}
        inning={play ? halfFull(locale, play.half, play.inning) : m.game.replay}
      />
      <div className="px-3 pb-2.5 pt-3 sm:px-4">
        <div className="flex min-h-11 items-start justify-between gap-3">
          <p className="min-w-0 text-sm font-semibold leading-5 [overflow-wrap:anywhere] sm:text-base sm:leading-5">
            {batter && <span className="mr-2 text-sky-200">{batter}</span>}
            {caption}
          </p>
          <span className="shrink-0 pt-0.5 text-xs font-medium tabular-nums text-slate-300">{counter}</span>
        </div>
        <input type="range" min={1} max={plays.length} step={1} value={Math.min(index + 1, plays.length)}
          aria-label={m.replay.seek} disabled={plays.length < 2}
          aria-valuetext={counter}
          onChange={(event) => {
            setPlaying(false);
            publish(replayPosition(Number(event.currentTarget.value) - 1));
          }}
          className="block h-7 w-full cursor-pointer accent-sky-400 [color-scheme:dark] disabled:cursor-default disabled:opacity-40" />
        <div className="flex flex-wrap items-center justify-between gap-1 py-1">
          <div className="flex items-center gap-1">
            <button type="button" className={button} onClick={() => go(-1)} aria-label={m.replay.previousAria} title={m.replay.previous} disabled={index === 0}>
              <SkipBack size={18} fill="currentColor" aria-hidden="true" />
            </button>
            <button type="button" className="inline-flex size-12 shrink-0 items-center justify-center rounded-full bg-sky-300 text-[#102339] transition-colors hover:bg-sky-200 focus-visible:outline-white"
              onClick={toggle} aria-label={action} title={action}>
              <ActionIcon size={21} fill={finished ? 'none' : 'currentColor'} aria-hidden="true" />
            </button>
            <button type="button" className={button} onClick={() => go(1)} aria-label={m.replay.nextAria} title={m.replay.next} disabled={index >= plays.length - 1}>
              <SkipForward size={18} fill="currentColor" aria-hidden="true" />
            </button>
          </div>
          <select aria-label={m.replay.speed} title={m.replay.speed}
            className="min-h-10 cursor-pointer rounded-lg border border-white/15 bg-[#20374f] px-2 text-sm font-semibold tabular-nums text-white"
            value={speed} onChange={(event) => setSpeed(Number(event.currentTarget.value))}>
            {[0.75, 1, 1.5, 2].map((rate) => <option key={rate} value={rate}>{rate.toLocaleString(locale)}×</option>)}
          </select>
        </div>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-white/15 pt-1.5 text-xs text-slate-200">
          <button type="button" role="switch" aria-checked={follow} onClick={() => setFollow(!follow)}
            className="inline-flex min-h-9 items-center gap-2 text-left hover:text-white">
            <span aria-hidden="true" className={`flex h-4 w-7 rounded-full p-0.5 ${follow ? 'justify-end bg-sky-300' : 'bg-slate-500'}`}>
              <span className={`size-3 rounded-full ${follow ? 'bg-slate-900' : 'bg-white'}`} />
            </span>
            {m.replay.follow}
          </button>
          <div className="flex flex-wrap gap-3">
            <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-green-400" />{m.replay.hit}</span>
            <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-red-400" />{m.replay.out}</span>
            <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-blue-400" />{m.replay.error}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
