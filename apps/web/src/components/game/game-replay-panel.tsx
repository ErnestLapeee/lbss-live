'use client';

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { GameReplay3D } from './game-replay-3d';
import { type ReplayPlay } from './game-replay';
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

export function GameReplayPanel({ plays, jumpEventId, jumpNonce, onActiveChange, listRef }: GameReplayPanelProps) {
  const { locale, messages: m } = useI18n();
  const [index, setIndex] = useState(0);
  const [beatIndex, setBeatIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [startBeat, setStartBeat] = useState(0);
  const [seekToken, setSeekToken] = useState(0);
  const [finished, setFinished] = useState(false);
  const playingRef = useRef(false);
  const indexRef = useRef(0);
  const runRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const playsRef = useRef(plays);
  const onActiveRef = useRef(onActiveChange);
  playsRef.current = plays;
  onActiveRef.current = onActiveChange;
  indexRef.current = index;

  useEffect(() => () => {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
  }, []);

  const restartAt = (nextIndex: number, beat: number, autoplay: boolean) => {
    runRef.current += 1;
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    const safeIndex = Math.max(0, Math.min(playsRef.current.length - 1, nextIndex));
    indexRef.current = safeIndex;
    playingRef.current = autoplay;
    setIndex(safeIndex);
    setStartBeat(beat);
    setBeatIndex(beat);
    setPlaying(autoplay);
    setFinished(false);
    setSeekToken((token) => token + 1);
  };

  useEffect(() => {
    if (!jumpNonce || jumpEventId == null) return;
    const found = findBeat(playsRef.current, jumpEventId);
    if (!found) return;
    restartAt(found.index, found.beat, true);
    // The nonce is the request. Reading the latest plays from the ref avoids replaying a jump when new events arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpNonce]);

  useEffect(() => {
    if (plays.length === 0) {
      onActiveRef.current(null);
      return;
    }
    if (index > plays.length - 1) {
      restartAt(plays.length - 1, 0, false);
    }
  }, [plays.length, index]);

  useLayoutEffect(() => {
    const current = playsRef.current;
    const play = current[index];
    const beat = play?.beats[beatIndex] ?? play?.beats[0];
    onActiveRef.current(play && beat ? { playId: play.id, eventId: beat.eventId } : null);

    const reveal = () => {
      const active = playsRef.current[index];
      const activeBeat = active?.beats[beatIndex] ?? active?.beats[0];
      const list = listRef.current;
      if (!active || !activeBeat || !list) return;
      const row = findReplayRow(list, activeBeat.eventId, active.id);
      // Move only the play list, so the page stays where the viewer left it.
      if (row) scrollReplayRowIntoList(list, row);
    };
    reveal();
    const list = listRef.current;
    if (!list) return;
    // Pitch-by-pitch expands the rows in place. Bring the current line back into the list after that reflow.
    const observer = new MutationObserver(() => reveal());
    observer.observe(list, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [index, beatIndex, listRef]);

  const play = plays[index] ?? null;
  const beat = play?.beats[beatIndex] ?? play?.beats[0] ?? null;
  const caption = beat?.caption && beat.caption !== play?.title
    ? `${play?.title} · ${beat.caption}`
    : (beat?.caption || play?.title || '');
  const textOnly = Boolean(
    beat
    && beat.ball.type === 'hidden'
    && beat.runners.length === 0
    && beat.fielderMoves.length === 0
    && beat.throws.length === 0,
  );

  const go = (delta: number) => {
    const next = Math.max(0, Math.min(plays.length - 1, indexRef.current + delta));
    if (next === indexRef.current && delta !== 0) return;
    restartAt(next, 0, playingRef.current);
  };

  const toggle = () => {
    if (!playingRef.current && finished) {
      restartAt(0, 0, true);
      return;
    }
    const next = !playingRef.current;
    playingRef.current = next;
    setPlaying(next);
    if (!next) runRef.current += 1;
  };

  const handleComplete = () => {
    if (!playingRef.current) return;
    if (indexRef.current >= playsRef.current.length - 1) {
      playingRef.current = false;
      setPlaying(false);
      setFinished(true);
      return;
    }
    const run = runRef.current;
    timerRef.current = window.setTimeout(() => {
      if (run !== runRef.current || !playingRef.current) return;
      const next = Math.min(playsRef.current.length - 1, indexRef.current + 1);
      indexRef.current = next;
      setIndex(next);
      setStartBeat(0);
      setBeatIndex(0);
      setSeekToken((token) => token + 1);
    }, 420);
  };

  if (plays.length === 0) {
    return <p className="mb-4 text-sm text-text-muted">{m.replay.empty}</p>;
  }

  return (
    <div className="mb-4">
      <GameReplay3D
        play={play}
        playing={playing}
        startBeat={startBeat}
        seekToken={seekToken}
        caption={caption}
        prominent={textOnly}
        onBeatIndex={setBeatIndex}
        onComplete={handleComplete}
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={toggle}
          aria-label={playing ? m.replay.pauseAria : m.replay.playAria}
          className="min-h-8 rounded-full border border-border bg-surface px-3 py-1 text-sm font-semibold text-text hover:bg-surface-alt"
        >
          {playing ? m.replay.pause : m.replay.play}
        </button>
        <button
          type="button"
          onClick={() => go(-1)}
          aria-label={m.replay.previousAria}
          disabled={index === 0}
          className="min-h-8 rounded-full border border-border bg-surface px-3 py-1 text-sm text-text hover:bg-surface-alt disabled:cursor-not-allowed disabled:text-text-faint"
        >
          {m.replay.previous}
        </button>
        <button
          type="button"
          onClick={() => go(1)}
          aria-label={m.replay.nextAria}
          disabled={index >= plays.length - 1}
          className="min-h-8 rounded-full border border-border bg-surface px-3 py-1 text-sm text-text hover:bg-surface-alt disabled:cursor-not-allowed disabled:text-text-faint"
        >
          {m.replay.next}
        </button>
        <p className="min-w-0 flex-1 text-sm leading-snug text-text">
          <span className="text-text-muted">{fill(m.replay.counter, { n: index + 1, total: plays.length })}</span>
          {play ? (
            <>
              <span className="text-text-faint"> · </span>
              <span className="text-text-muted">{halfFull(locale, play.half, play.inning)}</span>
              <span className="text-text-faint"> · </span>
              <span className="font-medium">{play.title}</span>
            </>
          ) : null}
        </p>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-text-muted">
        <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-green-500" /> {m.replay.hit}</span>
        <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-red-500" /> {m.replay.out}</span>
        <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-blue-500" /> {m.replay.error}</span>
      </div>
    </div>
  );
}

function findBeat(plays: ReplayPlay[], eventId: number): { index: number; beat: number } | null {
  for (let index = 0; index < plays.length; index++) {
    const beat = plays[index]!.beats.findIndex((item) => item.eventId === eventId);
    if (beat >= 0) return { index, beat };
  }
  return null;
}
