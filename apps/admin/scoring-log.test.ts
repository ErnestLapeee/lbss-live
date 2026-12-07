import assert from 'node:assert/strict';
import test from 'node:test';
import { eventMatchesLogFilter, eventsInLogGroup, groupScoringLog, matchesLogQuery, pitchLabel, pitchMark, type LogEvent } from './src/lib/scoring-log.ts';
import { changePlayOutcome, changedPlayFields, makePlayDraft, setPlayScorers, setScorerReason, summarizePlayChanges, validatePlayDraft } from './src/lib/scoring-play-edit.ts';

function evt(partial: Partial<LogEvent> & Pick<LogEvent, 'id' | 'eventNumber' | 'eventType'>): LogEvent {
  return {
    inning: 1,
    half: 'top',
    runsScored: 0,
    ...partial,
  };
}

test('pitches and the result are one plate appearance', () => {
  const groups = groupScoringLog([
    evt({ id: 1, eventNumber: 1, eventType: 'pitch', eventDetail: 'ball', batterId: 12 }),
    evt({ id: 2, eventNumber: 2, eventType: 'pitch', eventDetail: 'strike', batterId: 12 }),
    evt({ id: 3, eventNumber: 3, eventType: 'pitch', eventDetail: 'foul', batterId: 12 }),
    evt({ id: 4, eventNumber: 4, eventType: 'walk', eventDetail: 'Walk', batterId: 12 }),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, 'pa');
  if (groups[0].kind !== 'pa') return;
  assert.deepEqual(groups[0].pitches.map((p) => pitchMark(p.eventDetail)), ['B', 'S', 'F']);
  assert.equal(groups[0].result?.eventType, 'walk');
  assert.equal(groups[0].batterId, 12);
});

test('a stolen base during the count stays on that plate appearance', () => {
  const groups = groupScoringLog([
    evt({ id: 1, eventNumber: 1, eventType: 'pitch', eventDetail: 'ball', batterId: 12 }),
    evt({ id: 2, eventNumber: 2, eventType: 'stolen_base', eventDetail: 'Stolen base', batterId: 4 }),
    evt({ id: 3, eventNumber: 3, eventType: 'single', eventDetail: 'Single', batterId: 12, runsScored: 1 }),
  ]);
  assert.equal(groups.length, 1);
  if (groups[0].kind !== 'pa') return;
  assert.equal(groups[0].notes[0]?.eventType, 'stolen_base');
  assert.equal(groups[0].awayBefore, 0);
});

test('a substitution is its own row and the next half starts from the new score', () => {
  const groups = groupScoringLog([
    evt({ id: 1, eventNumber: 1, eventType: 'single', eventDetail: 'Single', batterId: 12, runsScored: 1, half: 'top', inning: 1 }),
    evt({ id: 2, eventNumber: 2, eventType: 'substitution', eventDetail: 'Pitching change', half: 'top', inning: 1 }),
    evt({ id: 3, eventNumber: 3, eventType: 'ground_out', eventDetail: 'Ground out', batterId: 8, half: 'bot', inning: 1 }),
  ]);
  assert.equal(groups.length, 3);
  assert.equal(groups[1].kind, 'note');
  assert.equal(groups[2].kind, 'pa');
  if (groups[2].kind !== 'pa') return;
  assert.equal(groups[2].awayBefore, 1);
  assert.equal(groups[2].homeBefore, 0);
  assert.equal(groups[2].half, 'bot');
});

test('a pitching change during the count stays with that at-bat', () => {
  const groups = groupScoringLog([
    evt({ id: 1, eventNumber: 1, eventType: 'pitch', eventDetail: 'strike', batterId: 25 }),
    evt({ id: 2, eventNumber: 2, eventType: 'pitch', eventDetail: 'foul', batterId: 25 }),
    evt({ id: 3, eventNumber: 3, eventType: 'substitution', eventDetail: '{}' }),
    evt({ id: 4, eventNumber: 4, eventType: 'strikeout_swinging', eventDetail: 'K', batterId: 25 }),
  ]);
  assert.equal(groups.length, 1);
  if (groups[0].kind !== 'pa') return;
  assert.equal(groups[0].pitches.length, 2);
  assert.equal(groups[0].notes[0]?.eventType, 'substitution');
  assert.equal(groups[0].result?.eventType, 'strikeout_swinging');
});

test('a runner advance after the result stays on that plate appearance', () => {
  const groups = groupScoringLog([
    evt({ id: 1, eventNumber: 1, eventType: 'single', eventDetail: 'Single', batterId: 33 }),
    evt({ id: 2, eventNumber: 2, eventType: 'advance', eventDetail: 'advance to second', batterId: 33 }),
    evt({ id: 3, eventNumber: 3, eventType: 'fly_out', eventDetail: 'Fly out', batterId: 42 }),
  ]);
  assert.equal(groups.length, 2);
  if (groups[0].kind !== 'pa') return;
  assert.equal(groups[0].notes[0]?.eventType, 'advance');
  assert.equal(groups[1].kind, 'pa');
});

test('log keeps order, hides deleted records and carries score adjustments across halves', () => {
  const groups = groupScoringLog([
    evt({ id: 4, eventNumber: 4, inning: 1, half: 'bottom', eventType: 'ground_out' }),
    evt({ id: 1, eventNumber: 1, eventType: 'single', runsScored: 1 }),
    evt({ id: 2, eventNumber: 2, eventType: 'adjust_score', eventDetail: '{"awayDelta":-1,"homeDelta":2}' }),
    evt({ id: 3, eventNumber: 3, eventType: 'home_run', runsScored: 1, isDeleted: true }),
  ]);
  assert.deepEqual(groups.flatMap((group) => eventsInLogGroup(group).map((e) => e.eventNumber)), [1, 2, 4]);
  assert.deepEqual([groups[2].awayBefore, groups[2].homeBefore], [0, 2]);
});

test('log search finds play numbers and associated players without diacritics', () => {
  const records = [
    evt({ id: 5, eventNumber: 16, eventType: 'pitch', eventDetail: 'called_strike', pitcherId: 7 }),
    evt({ id: 16, eventNumber: 17, eventType: 'stolen_base', runnerSecondId: 8 }),
  ];
  const name = (id: number) => id === 7 ? 'Jānis Bērziņš' : 'Aīna Ozola';
  assert.equal(pitchLabel(records[0].eventDetail), 'Called strike');
  assert.equal(matchesLogQuery(records, '#16', name), true);
  assert.equal(matchesLogQuery(records, '5', name), false);
  assert.equal(matchesLogQuery(records, 'berzins called', name), true);
  assert.equal(matchesLogQuery(records.filter((event) => eventMatchesLogFilter(event, 'runners')), 'aina stolen base', name), true);
  assert.equal(eventMatchesLogFilter(evt({ id: 18, eventNumber: 18, eventType: 'end_half_inning' }), 'changes'), true);
});

test('corrections send just changed fields and preserve old scoring and half spelling', () => {
  const draft = makePlayDraft(evt({ id: 4, eventNumber: 4, eventType: 'single', half: 'bottom', runsScored: 2 }));
  assert.equal(draft.half, 'bot');
  assert.deepEqual(changedPlayFields(draft, { ...draft, runnersScored: [], eventDetail: 'Updated description' }), {
    eventDetail: 'Updated description',
  });
  assert.equal(validatePlayDraft(draft, { eventDetail: 'Updated description' }), null);
});

test('scorer changes synchronize runs and preserve reasons by player', () => {
  const original = makePlayDraft({
    ...evt({ id: 4, eventNumber: 4, eventType: 'double', runsScored: 2, runnersScored: [9, 8] }),
    runnerScoredReasons: ['wild_pitch', 'on_throw'],
  });
  const one = setPlayScorers(original, [8]);
  assert.deepEqual(changedPlayFields(original, one), { runsScored: 1, runnersScored: [8], runnerScoredReasons: ['on_throw'] });
  const two = setPlayScorers(one, [8, 7]);
  assert.deepEqual(two.runnerScoredReasons, ['on_throw', 'on_play']);
  assert.deepEqual(setScorerReason(two, 1, 'error').runnerScoredReasons, ['on_throw', 'error']);
  assert.match(validatePlayDraft({ ...two, runnerSecondId: 7 }, { runnerSecondId: 7 })!, /cannot still be on base/);
  assert.match(validatePlayDraft({ ...one, rbi: 2 }, { runsScored: 1 })!, /RBI/);
});

test('changing an automatic play description preserves runner notes', () => {
  const original = makePlayDraft(evt({
    id: 4, eventNumber: 4, eventType: 'single', eventDetail: 'Jānis Bērziņš: single. Aīna Ozola scores',
  }));
  const corrected = changePlayOutcome(original, 'double', 'Jānis Bērziņš');
  assert.deepEqual(changedPlayFields(original, corrected), {
    eventType: 'double', eventDetail: 'Jānis Bērziņš: Double. Aīna Ozola scores',
  });
  assert.equal(changePlayOutcome({ ...original, eventDetail: 'single: runner held' }, 'double', '').eventDetail, 'Double: runner held');
});

test('correction review describes only changed values, with names and section links', () => {
  const original = makePlayDraft(evt({ id: 1, eventNumber: 1, eventType: 'single', runnerFirstId: 7 }));
  const draft = { ...original, runnerFirstId: null, runnerSecondId: 7 };
  assert.deepEqual(summarizePlayChanges(original, draft, () => 'Aīna Ozola'), [
    { key: 'runnerFirstId', section: 'Runners', label: 'First base', before: 'Aīna Ozola', after: '—' },
    { key: 'runnerSecondId', section: 'Runners', label: 'Second base', before: '—', after: 'Aīna Ozola' },
  ]);
});
