import {
  computePlayerGameBattingLinesFromEvents,
  isBetweenPitchEvent,
  isPlateAppearanceEvent,
  type BattingFromEventsRow,
  type GameState,
} from '@lbss/shared';

export interface ScoreboardSituation {
  id: number;
  status: string;
  inning: number;
  half: 'top' | 'bot';
  outs: number;
  balls: number;
  strikes: number;
  homeScore: number;
  awayScore: number;
  bases: { first: boolean; second: boolean; third: boolean };
  /** Full team name as saved on the team. */
  awayName: string;
  homeName: string;
  /** Saved short name, or the full name when the team has none. */
  awayAbbr: string;
  homeAbbr: string;
  awayLogoUrl: string | null;
  homeLogoUrl: string | null;
  pitcherName: string | null;
  /**
   * Pitches this pitcher has thrown in the game — the "P:" on the bug.
   * Null when the events never identify a pitcher.
   */
  pitchCount: number | null;
  batterName: string | null;
  batterOrder: number | null;
  /**
   * Season average like ".268", "1.000", or ".000".
   * Null only when this batter has no at-bat counts for the season.
   */
  batterAvg: string | null;
}

export interface ScoreboardEventLite {
  eventNumber: number;
  inning: number;
  half: string;
  batterId: number | null;
  pitcherId: number | null;
  eventType: string;
  eventDetail?: string | null;
  isDeleted?: boolean | null;
}

export interface ScoreboardLineupSpot {
  teamId: number;
  playerId: number | null;
  battingOrder: number | null;
  position: number | null;
  isStarter?: boolean | null;
  isActive?: boolean | null;
}

/** Short name when the team has one, otherwise the full name. */
export function teamLabel(shortName: string | null | undefined, name: string | null | undefined): string {
  const short = (shortName ?? '').trim();
  if (short) return short;
  const full = (name ?? '').trim();
  return full || 'Team';
}

/** Full name saved on the team. A blank name falls back to the short label. */
function teamName(name: string | null | undefined, shortName: string | null | undefined): string {
  const full = (name ?? '').trim();
  if (full) return full;
  return teamLabel(shortName, name);
}

function cleanText(value: string | null | undefined): string | null {
  const text = (value ?? '').trim();
  return text || null;
}

/**
 * Last name, the way the bug prints it. Falls back to the given name.
 * A one-letter last name paints as a clipped fragment ("1.B"), so the bug
 * uses the fuller first and last name stored for that player.
 */
export function broadcastPlayerName(first: string | null | undefined, last: string | null | undefined): string | null {
  const lastName = cleanText(last);
  const firstName = cleanText(first);
  if (lastName && lastName.length >= 2) return lastName;
  const parts = [firstName, lastName].filter((part): part is string => Boolean(part));
  return parts.join(' ') || null;
}

/** ".268" from a stored average. 1.000 stays 1.000. Null when the value is missing. */
export function formatBattingAvg(value: string | number | null | undefined): string | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  const fixed = n.toFixed(3);
  return fixed.startsWith('0') ? fixed.slice(1) : fixed;
}

export interface BattingAvgRow {
  teamId: number;
  hits: number | string | null;
  atBats: number | string | null;
  battingAvg: string | number | null;
}

function statCount(value: number | string | null | undefined): number | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Prefer one stored season average. Otherwise hits divided by at-bats.
 * A real zero-at-bat line is ".000". No row, and no at-bat count, stays blank.
 */
export function battingAverageFromSeason(
  rows: BattingAvgRow[],
  teamId: number | null,
): string | null {
  if (!rows.length) return null;
  const onTeam = teamId == null ? [] : rows.filter((row) => row.teamId === teamId);
  const chosen = onTeam.length ? onTeam : rows;
  if (chosen.length === 1) {
    const stored = formatBattingAvg(chosen[0].battingAvg);
    if (stored) return stored;
  }
  const counted = chosen.filter((row) => statCount(row.atBats) != null);
  if (!counted.length) return null;
  const hits = counted.reduce((sum, row) => sum + (statCount(row.hits) ?? 0), 0);
  const atBats = counted.reduce((sum, row) => sum + (statCount(row.atBats) ?? 0), 0);
  if (atBats <= 0) return formatBattingAvg(0);
  return formatBattingAvg(hits / atBats);
}

function summedBattingCounts(
  rows: BattingAvgRow[],
  teamId: number | null,
): { hits: number; atBats: number } | null {
  if (!rows.length) return null;
  const onTeam = teamId == null ? [] : rows.filter((row) => row.teamId === teamId);
  const chosen = onTeam.length ? onTeam : rows;
  const counted = chosen.filter((row) => statCount(row.atBats) != null);
  if (!counted.length) return null;
  return {
    hits: counted.reduce((sum, row) => sum + (statCount(row.hits) ?? 0), 0),
    atBats: counted.reduce((sum, row) => sum + (statCount(row.atBats) ?? 0), 0),
  };
}

/**
 * Hits and at-bats already recorded in this game's event log.
 * Null when this batter has no at-bats yet. Walks alone are not an average.
 * The caller adds this only while the game is still unfinalized, so it is not
 * already inside the season or game batting rows.
 */
export function liveGameBattingCounts(
  events: BattingFromEventsRow[],
  lineup: Array<{ playerId: number | null; teamId: number; isActive?: boolean | null }>,
  homeTeamId: number,
  awayTeamId: number,
  batterId: number | null,
): { hits: number; atBats: number } | null {
  if (batterId == null) return null;
  const playerTeamMap = new Map<number, number>();
  const activeFirst = [...lineup].sort(
    (a, b) => Number(a.isActive === false) - Number(b.isActive === false),
  );
  for (const row of activeFirst) {
    if (row.playerId == null || playerTeamMap.has(row.playerId)) continue;
    playerTeamMap.set(row.playerId, row.teamId);
  }
  const line = computePlayerGameBattingLinesFromEvents({
    events,
    homeTeamId,
    awayTeamId,
    playerTeamMap,
  }).get(batterId);
  if (!line || line.atBats <= 0) return null;
  return { hits: line.hits, atBats: line.atBats };
}

/**
 * The stored player-season average when that row has one.
 * When the season row is missing, the same shape computed from game batting lines.
 * At-bats from the live game are folded in when the stored rows do not include them yet.
 * No at-bats anywhere stays null. A counted zero-at-bat season line stays ".000".
 */
export function resolveBatterAverage(
  seasonRows: BattingAvgRow[],
  gameRows: BattingAvgRow[],
  teamId: number | null,
  liveGame?: { hits: number; atBats: number } | null,
): string | null {
  const stored = battingAverageFromSeason(seasonRows, teamId) ?? battingAverageFromSeason(gameRows, teamId);
  const liveAtBats = liveGame == null ? 0 : statCount(liveGame.atBats) ?? 0;
  const liveHits = liveGame == null ? 0 : statCount(liveGame.hits) ?? 0;
  if (liveAtBats <= 0) return stored;
  const base = summedBattingCounts(seasonRows, teamId) ?? summedBattingCounts(gameRows, teamId);
  if (!base) return stored ?? formatBattingAvg(liveHits / liveAtBats);
  return formatBattingAvg((base.hits + liveHits) / (base.atBats + liveAtBats));
}

function halfOf(value: string | null | undefined): 'top' | 'bot' {
  const raw = String(value ?? '').trim().toLowerCase();
  return raw === 'bot' || raw === 'bottom' ? 'bot' : 'top';
}

/**
 * One pitch for the "P:" count.
 * Each pitch event is a pitch. The plate-appearance result is the pitch that
 * ended the at-bat: the scorer stores ball four, strike three, and the ball in
 * play as that result, not as a second pitch event. Runner plays are not pitches.
 */
function isThrownPitch(eventType: string): boolean {
  return eventType === 'pitch' || isPlateAppearanceEvent(eventType);
}

/** A finished plate appearance. Pitches, runner plays, and substitutions do not move the order. */
function advancesBattingOrder(eventType: string): boolean {
  return eventType !== 'pitch' && eventType !== 'substitution' && !isBetweenPitchEvent(eventType);
}

/**
 * Who is due up when the current at-bat has no pitch yet (the count is 0-0).
 * The cursor matches the scorer: completed plate appearances for this team,
 * then the active batting order. A youth lineup cycles every hitter. An adult
 * lineup cycles the first nine spots, so a tenth slot does not bat.
 */
function dueBatter(input: {
  battingTeamId: number;
  plateAppearances: number;
  lineup: ScoreboardLineupSpot[];
  youth: boolean;
}): { playerId: number; battingOrder: number } | null {
  const active = input.lineup.filter((row) =>
    row.teamId === input.battingTeamId
    && row.isActive !== false
    && (row.battingOrder ?? 0) > 0,
  );
  if (!active.length) return null;
  const orders = [...new Set(active.map((row) => Math.floor(row.battingOrder as number)))].sort((a, b) => a - b);
  const youth = input.youth || orders.some((order) => order > 10);
  const slot = youth
    ? orders[input.plateAppearances % orders.length]
    : (input.plateAppearances % 9) + 1;
  const spot = active.find((row) => row.battingOrder === slot && row.playerId != null);
  if (spot?.playerId == null || spot.battingOrder == null) return null;
  return { playerId: spot.playerId, battingOrder: Math.floor(spot.battingOrder) };
}

function pitchingChange(detail: string | null | undefined): { teamId: number; playerId: number } | null {
  if (!detail) return null;
  try {
    const parsed = JSON.parse(detail) as { kind?: string; position?: number; teamId?: number; inPlayerId?: number };
    if (parsed.kind === 'player_change' && parsed.position === 1 && parsed.teamId && parsed.inPlayerId) {
      return { teamId: parsed.teamId, playerId: parsed.inPlayerId };
    }
  } catch {
    // Substitution detail is free text on older events.
  }
  return null;
}

/**
 * Current pitcher (the one fielding this half) and the batter at the plate.
 * Pitch count is that pitcher's pitches in the game. An open at-bat uses the
 * batter on the pitches. Before the first pitch of an at-bat, the batter is
 * whoever the lineup says is due. Runner events do not change either one.
 */
export function broadcastMatchup(input: {
  state: Pick<GameState, 'inning' | 'half'>;
  homeTeamId: number;
  awayTeamId: number;
  events: ScoreboardEventLite[];
  lineup?: ScoreboardLineupSpot[];
  /** Jaunieši / youth seasons bat the whole active order, including past nine. */
  youth?: boolean;
}): {
  pitcherId: number | null;
  pitchCount: number | null;
  batterId: number | null;
  batterOrder: number | null;
} {
  const lineup = input.lineup ?? [];
  const startingPitcher = (teamId: number): number | null => {
    const pitchers = lineup.filter((row) => row.teamId === teamId && row.position === 1 && row.playerId != null);
    const starter = pitchers.find((row) => row.isStarter === true);
    if (starter?.playerId != null) return starter.playerId;
    const active = pitchers.find((row) => row.isActive !== false);
    return active?.playerId ?? null;
  };

  let homePitcher = startingPitcher(input.homeTeamId);
  let awayPitcher = startingPitcher(input.awayTeamId);
  const pitches = new Map<number, number>();
  let openBatterId: number | null = null;
  let plateAppearances = 0;
  const inning = Math.max(1, input.state.inning);
  const half = input.state.half === 'bot' ? 'bot' : 'top';

  const events = input.events
    .filter((event) => !event.isDeleted)
    .slice()
    .sort((a, b) => a.eventNumber - b.eventNumber);

  for (const event of events) {
    if (event.eventType === 'substitution') {
      const change = pitchingChange(event.eventDetail);
      if (change?.teamId === input.homeTeamId) homePitcher = change.playerId;
      else if (change?.teamId === input.awayTeamId) awayPitcher = change.playerId;
      continue;
    }

    const eventHalf = halfOf(event.half);
    const fieldingPitcher = eventHalf === 'top' ? homePitcher : awayPitcher;
    const pitcherId = event.pitcherId ?? fieldingPitcher;
    if (event.pitcherId != null) {
      if (eventHalf === 'top') homePitcher = event.pitcherId;
      else awayPitcher = event.pitcherId;
    }
    if (pitcherId != null && isThrownPitch(event.eventType)) {
      pitches.set(pitcherId, (pitches.get(pitcherId) ?? 0) + 1);
    }

    if (eventHalf === half && advancesBattingOrder(event.eventType)) plateAppearances += 1;
    if (event.inning !== inning || eventHalf !== half) continue;
    if (event.eventType === 'pitch' && event.batterId != null) openBatterId = event.batterId;
    else if (advancesBattingOrder(event.eventType)) openBatterId = null;
  }

  const pitcherId = half === 'top' ? homePitcher : awayPitcher;
  const battingTeamId = half === 'bot' ? input.homeTeamId : input.awayTeamId;
  const due = dueBatter({
    battingTeamId,
    plateAppearances,
    lineup,
    youth: input.youth === true,
  });
  const batterId = openBatterId ?? due?.playerId ?? null;
  const spot = batterId == null
    ? undefined
    : lineup.find((row) =>
      row.playerId === batterId
      && row.teamId === battingTeamId
      && row.isActive !== false
      && (row.battingOrder ?? 0) > 0,
    );

  const sameAsDue = batterId != null && batterId === due?.playerId;
  return {
    pitcherId,
    pitchCount: pitcherId == null ? null : (pitches.get(pitcherId) ?? 0),
    batterId,
    batterOrder: spot?.battingOrder ?? (sameAsDue ? due?.battingOrder ?? null : null),
  };
}

export function scoreboardSituation(input: {
  id: number;
  status: string | null | undefined;
  state: GameState;
  awayName: string | null | undefined;
  awayShort: string | null | undefined;
  homeName: string | null | undefined;
  homeShort: string | null | undefined;
  awayLogoUrl?: string | null;
  homeLogoUrl?: string | null;
  pitcherName?: string | null;
  pitchCount?: number | null;
  batterName?: string | null;
  batterOrder?: number | null;
  batterAvg?: string | null;
}): ScoreboardSituation {
  const outs = Math.max(0, Math.min(3, input.state.outs));
  const awayName = teamName(input.awayName, input.awayShort);
  const homeName = teamName(input.homeName, input.homeShort);
  const awayAbbr = teamLabel(input.awayShort, input.awayName);
  const homeAbbr = teamLabel(input.homeShort, input.homeName);
  const pitchCount = input.pitchCount == null || !Number.isFinite(input.pitchCount)
    ? null
    : Math.max(0, Math.floor(input.pitchCount));
  const order = input.batterOrder == null || !Number.isFinite(input.batterOrder)
    ? null
    : Math.floor(input.batterOrder);
  return {
    id: input.id,
    status: (input.status ?? 'scheduled').trim() || 'scheduled',
    inning: Math.max(1, input.state.inning),
    half: input.state.half === 'bot' ? 'bot' : 'top',
    outs,
    balls: Math.max(0, Math.min(3, input.state.balls)),
    strikes: Math.max(0, Math.min(2, input.state.strikes)),
    homeScore: input.state.homeScore,
    awayScore: input.state.awayScore,
    bases: {
      first: input.state.bases.first != null,
      second: input.state.bases.second != null,
      third: input.state.bases.third != null,
    },
    awayName,
    homeName,
    awayAbbr,
    homeAbbr,
    awayLogoUrl: cleanText(input.awayLogoUrl),
    homeLogoUrl: cleanText(input.homeLogoUrl),
    pitcherName: cleanText(input.pitcherName),
    pitchCount,
    batterName: cleanText(input.batterName),
    batterOrder: order != null && order > 0 ? order : null,
    batterAvg: formatBattingAvg(input.batterAvg),
  };
}
