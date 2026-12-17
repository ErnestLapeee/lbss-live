import assert from 'node:assert/strict';
import test from 'node:test';
import { discardBook, dropLastPending, enqueueOp, readBook, writeBook, replayBook, shiftPending, type ScoringSnapshot } from './src/lib/scoring-book.ts';

function base(): ScoringSnapshot {
  return {
    game: { homeTeamId: 1, awayTeamId: 2 },
    events: [],
    homeLineup: [],
    awayLineup: [
      {
        id: 1,
        playerId: 10,
        teamId: 2,
        battingOrder: 1,
        position: 1,
        isActive: true,
        firstName: 'Pat',
        lastName: 'Pitcher',
      },
      {
        id: 2,
        playerId: 11,
        teamId: 2,
        battingOrder: 2,
        position: 2,
        isActive: true,
        firstName: 'Out',
        lastName: 'Going',
      },
    ],
    homeRoster: [],
    awayRoster: [
      { playerId: 11, teamId: 2, firstName: 'Out', lastName: 'Going' },
      { playerId: 12, teamId: 2, firstName: 'In', lastName: 'Coming', bats: 'S', jerseyNumber: '7' },
    ],
  };
}

test('a saved pitch updates the count on the phone', () => {
  const view = replayBook(base(), [
    { id: 'pitch-1', kind: 'event', body: { eventType: 'pitch', eventDetail: 'ball', half: 'top', inning: 1 } },
  ]);
  assert.equal(view.state.balls, 1);
  assert.equal(view.state.strikes, 0);
  assert.equal(view.pending, 1);
});

test('undo removes the last saved play', () => {
  const view = replayBook(base(), [
    { id: 'pitch-1', kind: 'event', body: { eventType: 'pitch', eventDetail: 'ball', half: 'top', inning: 1 } },
    { id: 'undo-1', kind: 'undo', targetEventNumber: 1 },
  ]);
  assert.equal(view.state.balls, 0);
  assert.equal(view.events[0]?.isDeleted, true);
});

test('a substitution parks the outgoing player and brings in the roster player', () => {
  const view = replayBook(base(), [
    {
      id: 'sub-1',
      kind: 'substitute',
      body: { outPlayerId: 11, inPlayerId: 12, teamId: 2, position: 2, inning: 1, half: 'top', subKind: 'defensive' },
    },
  ]);
  const incoming = view.awayLineup.find((row) => row.isActive && row.playerId === 12);
  const outgoing = view.awayLineup.find((row) => row.playerId === 11);
  assert.equal(incoming?.lastName, 'Coming');
  assert.equal(incoming?.bats, 'S');
  assert.equal(incoming?.jerseyNumber, '7');
  assert.equal(outgoing?.isActive, false);
  assert.equal(view.events.at(-1)?.eventType, 'substitution');
});

test('a play that already uploaded stays in the book when a later one is still waiting', () => {
  discardBook(100);
  enqueueOp(100, base(), {
    id: 'pitch-1',
    kind: 'event',
    body: { eventType: 'pitch', eventDetail: 'ball', half: 'top', inning: 1 },
  });
  enqueueOp(100, base(), {
    id: 'pitch-2',
    kind: 'event',
    body: { eventType: 'pitch', eventDetail: 'strike', half: 'top', inning: 1 },
  });
  const next = shiftPending(100);
  assert.equal(next?.pending.length, 1);
  assert.equal(next?.base.events.filter((event) => !event.isDeleted).length, 1);
  const view = replayBook(next!.base, next!.pending);
  assert.equal(view.state.balls, 1);
  assert.equal(view.state.strikes, 1);
  discardBook(100);
});

test('a rejected play can be removed without deleting the ones still waiting', () => {
  discardBook(101);
  enqueueOp(101, base(), {
    id: 'pitch-1',
    kind: 'event',
    body: { eventType: 'pitch', eventDetail: 'ball', half: 'top', inning: 1 },
  });
  enqueueOp(101, base(), {
    id: 'pitch-2',
    kind: 'event',
    body: { eventType: 'pitch', eventDetail: 'strike', half: 'top', inning: 1 },
  });
  dropLastPending(101);
  const book = readBook(101);
  assert.equal(book?.pending.length, 1);
  assert.equal(replayBook(book!.base, book!.pending).state.balls, 1);
  discardBook(101);
});

test('queued plays stay in order until they are sent', () => {
  discardBook(99);
  const first = enqueueOp(99, base(), {
    id: 'pitch-1',
    kind: 'event',
    body: { eventType: 'pitch', eventDetail: 'strike', half: 'top', inning: 1 },
  });
  assert.equal(first.state.strikes, 1);
  const second = enqueueOp(99, base(), { id: 'undo-1', kind: 'undo', targetEventNumber: 1 });
  assert.equal(second.state.strikes, 0);
  assert.equal(second.pending, 2);
  discardBook(99);
});

test('the offline revision chain survives partial upload and rejects a competing tab', () => {
  const snapshot = base();
  snapshot.game.bookRevision = 'initial';
  const event = { eventType: 'pitch', eventDetail: 'ball', inning: 1, half: 'top' };
  const first = enqueueOp(104, snapshot, { id: 'my-pitch', kind: 'event', expectedRevision: 'initial', body: event });
  assert.equal(first.game.bookRevision, 'op:my-pitch');
  assert.equal(snapshot.game.bookRevision, 'initial');
  assert.throws(() => enqueueOp(104, snapshot, {
    id: 'other-tab', kind: 'event', expectedRevision: 'initial', body: event,
  }), /changed/);
  const undo = enqueueOp(104, first, { id: 'undo-pitch', kind: 'undo', targetEventNumber: 1, expectedRevision: 'op:my-pitch' });
  assert.equal(undo.game.bookRevision, 'op:undo-pitch');
  const next = shiftPending(104, 'my-pitch')!;
  assert.equal(next.base.game.bookRevision, 'op:my-pitch');
  assert.equal(next.pending[0].expectedRevision, 'op:my-pitch');
  assert.equal(replayBook(next.base, next.pending).game.bookRevision, 'op:undo-pitch');
  discardBook(104);
});

test('shared devices omit licence data on offline reads and writes without losing the queue', () => {
  const snapshot = base();
  snapshot.game.id = 112;
  Object.assign(snapshot.awayRoster[1], { licensePaid: 'paid' });
  const queued = { id: 'preserve-me', kind: 'undo' as const, expectedRevision: 'old', targetEventNumber: 1 };
  let saved = JSON.stringify({ base: snapshot, pending: [queued] });
  const localStorage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } };
  const initial = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage } });
  try {
    const restored = readBook(112)!;
    assert.deepEqual(restored.pending, [queued]);
    assert.deepEqual(restored.base.awayRoster[1], base().awayRoster[1]);
    writeBook(112, { base: snapshot, pending: [queued] });
    assert.ok(!saved.includes('licensePaid'));
    assert.deepEqual(JSON.parse(saved).pending, [queued]);
    assert.ok(Object.hasOwn(snapshot.awayRoster[1], 'licensePaid'), 'keep the live roster untouched');
  } finally {
    if (initial) Object.defineProperty(globalThis, 'window', initial);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
