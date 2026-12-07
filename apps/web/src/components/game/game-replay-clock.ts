import type { ReplayBeat, ReplayPlay } from './game-replay';

export type ReplayFrame = { beat: ReplayBeat | null; elapsed: number };

export type ReplayPosition = {
  index: number;
  beat: number;
  elapsed: number;
  finished: boolean;
};

const BETWEEN_PLAYS = 0.42;

function beatDuration(plays: readonly ReplayPlay[], index: number, beat: number): number {
  const beats = plays[index]!.beats;
  return beats[beat]!.duration + (beat === beats.length - 1 && index < plays.length - 1 ? BETWEEN_PLAYS : 0);
}

export function replayPosition(index = 0, beat = 0): ReplayPosition {
  return { index, beat, elapsed: 0, finished: false };
}

export function findReplayEvent(plays: readonly ReplayPlay[], eventId: number) {
  for (let index = 0; index < plays.length; index += 1) {
    const beat = plays[index]!.beats.findIndex((entry) => entry.eventId === eventId);
    if (beat >= 0) return replayPosition(index, beat);
  }
  return null;
}

/** Gap time belongs to the clock too, so pausing can never lose the next play. */
export function advanceReplay(plays: readonly ReplayPlay[], from: ReplayPosition, seconds: number): ReplayPosition {
  if (from.finished || seconds <= 0) return from;
  let { index, beat, elapsed } = from;
  elapsed += seconds;
  for (; index < plays.length; index += 1, beat = 0) {
    const beats = plays[index]!.beats;
    for (; beat < beats.length; beat += 1) {
      const current = beats[beat]!;
      const lastBeat = beat === beats.length - 1;
      const last = lastBeat && index === plays.length - 1;
      const duration = beatDuration(plays, index, beat);
      if (elapsed < duration) return { index, beat, elapsed, finished: false };
      if (last) return { index, beat, elapsed: current.duration, finished: true };
      elapsed -= duration;
    }
  }
  return from;
}

/** If the scorer edits the feed while replay is open, keep the same recorded event in view. */
export function reconcileReplay(
  previous: readonly ReplayPlay[], next: readonly ReplayPlay[], position: ReplayPosition,
): ReplayPosition {
  const oldPlay = previous[position.index];
  const event = oldPlay?.beats[position.beat];
  const found = event == null ? null : findReplayEvent(next, event.eventId);
  if (!found) {
    const samePlay = oldPlay ? next.findIndex((play) => play.id === oldPlay.id) : -1;
    return replayPosition(samePlay >= 0 ? samePlay : Math.min(position.index, Math.max(0, next.length - 1)));
  }
  const play = next[found.index]!;
  return {
    ...found,
    elapsed: Math.min(position.elapsed, beatDuration(next, found.index, found.beat)),
    finished: position.finished && found.index === next.length - 1 && found.beat === play.beats.length - 1,
  };
}
