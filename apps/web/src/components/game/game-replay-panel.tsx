'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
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

const button = 'min-h-11 rounded-lg border border-border bg-surface px-3 text-sm font-medium text-text hover:bg-surface-alt disabled:cursor-not-allowed disabled:opacity-40';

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

  const textOnly = Boolean(
    beat
    && beat.ball.type === 'hidden'
    && beat.runners.length === 0
    && beat.fielderMoves.length === 0
    && beat.throws.length === 0,
  );

  const go = (delta: number) => {
    const next = Math.max(0, Math.min(plays.length - 1, clock.current.index + delta));
    if (next !== clock.current.index) publish(replayPosition(next));
  };

  const toggle = () => {
    if (finished) publish(replayPosition());
    setPlaying(!playing);
  };

  if (plays.length === 0) {
    return <p className="mb-4 text-sm text-text-muted">{m.replay.empty}</p>;
  }

  return (
    <div className="mb-4">
      <GameReplay3D
        frame={frame}
        invalidateRef={invalidateField}
        caption={beat?.caption || play?.title || ''}
        prominent={textOnly}
      />
      <div className="mx-auto mt-3 max-w-4xl rounded-xl border border-border bg-surface-alt/60 p-3">
        <p className="text-sm font-semibold tabular-nums text-text">
          {fill(m.replay.counter, { n: Math.min(index + 1, plays.length), total: plays.length })}
          {play && <span className="font-normal text-text-muted"> · {halfFull(locale, play.half, play.inning)}</span>}
        </p>
        <input type="range" min={1} max={plays.length} step={1} value={Math.min(index + 1, plays.length)}
          aria-label={m.replay.seek} disabled={plays.length < 2}
          aria-valuetext={fill(m.replay.counter, { n: index + 1, total: plays.length })}
          onChange={(event) => {
            setPlaying(false);
            publish(replayPosition(Number(event.currentTarget.value) - 1));
          }}
          className="my-1 h-8 w-full cursor-pointer accent-current text-text disabled:cursor-default disabled:opacity-40" />
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={`${button} font-bold`} onClick={toggle}
            aria-label={playing ? m.replay.pauseAria : finished ? m.replay.restartAria : m.replay.playAria}>
            {playing ? m.replay.pause : finished ? m.replay.restart : m.replay.play}
          </button>
          <button type="button" className={button} onClick={() => go(-1)} aria-label={m.replay.previousAria} disabled={index === 0}>
            {m.replay.previous}
          </button>
          <button type="button" className={button} onClick={() => go(1)} aria-label={m.replay.nextAria} disabled={index >= plays.length - 1}>
            {m.replay.next}
          </button>
          <select aria-label={m.replay.speed} className={button} value={speed} onChange={(event) => setSpeed(Number(event.currentTarget.value))}>
            {[0.75, 1, 1.5, 2].map((rate) => <option key={rate} value={rate}>{rate.toLocaleString(locale)}×</option>)}
          </select>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-muted">
          <label className="inline-flex min-h-9 cursor-pointer items-center gap-2">
            <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.currentTarget.checked)} />
            {m.replay.follow}
          </label>
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-green-500" /> {m.replay.hit}</span>
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-red-500" /> {m.replay.out}</span>
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-blue-500" /> {m.replay.error}</span>
        </div>
      </div>
    </div>
  );
}
