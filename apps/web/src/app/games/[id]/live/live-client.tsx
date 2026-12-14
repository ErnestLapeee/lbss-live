'use client';

import { useCallback, useEffect, useState, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useGameSocket } from '@/hooks/useGameSocket';
import { formatPlayByPlay } from '@/lib/format-play';
import type { ReplayCursor } from '@/components/game/game-replay-panel';
import { useApiBase } from '@/lib/api-context';
import { getStatAbbreviationMeaning } from '@/lib/stat-abbreviations';
import { fill, halfFull, plural } from '@/lib/i18n/format';
import { useI18n } from '@/lib/i18n/locale-context';
import { aggregatePitchingStatsByPitcher, inningsFromOuts, boundsFromEvents, buildPublicLineScores, formatLineScoreCell, computePlayerGameBattingLinesFromEvents, type PlayerGameBattingCounts } from '@lbss/shared';
import { formatGameDateLong } from '@/lib/game-datetime';
import { normalizeGameEvents, tryExtractEventArray } from '@/lib/normalize-game-events';
import { buildPositionMapsByEvent } from '@/lib/position-maps-by-event';
import { usePollingWhenVisible } from '@/hooks/use-polling-when-visible';
import { resolveTeamLogoUrl } from '@/lib/team-logo';

// Both the script builder and the field import 3D geometry. Load them together
// only when a viewer requests replay.
async function loadReplay() {
  const [{ buildReplayScript }, { GameReplayPanel }] = await Promise.all([
    import('@/components/game/game-replay'),
    import('@/components/game/game-replay-panel'),
  ]);
  return { buildReplayScript, GameReplayPanel };
}

/** Fetch a JSON array from the public proxy; returns null on non-OK or parse errors so callers do not replace state with []. */
async function fetchPublicJsonArray(url: string, signal?: AbortSignal): Promise<any[] | null> {
  try {
    const r = await fetch(url, { cache: 'no-store', signal });
    if (!r.ok) return null;
    const data = await r.json();
    return Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

/** Game events: accept array or `{ events: [...] }`; null on malformed HTTP response. */

async function fetchPublicGameEvents(gameId: number, signal?: AbortSignal): Promise<any[] | null> {
  try {
    const r = await fetch(`/api/proxy/public/games/${gameId}/events`, { cache: 'no-store', signal });
    if (!r.ok) return null;
    const data = await r.json();
    return tryExtractEventArray(data);
  } catch {
    return null;
  }
}

const POS_LABELS: Record<number, string> = {
  1: 'P', 2: 'C', 3: '1B', 4: '2B', 5: '3B', 6: 'SS', 7: 'LF', 8: 'CF', 9: 'RF', 10: 'DH',
};

const RUNNER_EVENT_TYPES = new Set([
  'stolen_base', 'caught_stealing', 'picked_off', 'wild_pitch', 'passed_ball',
  'balk', 'advance', 'advance_on_error', 'defensive_indifference',
  'runner_interference', 'appeal_play', 'tagged_out', 'force_out',
  'hit_by_ball', 'missed_base', 'left_base_early', 'left_base_path',
  'offensive_interference', 'passed_runner', 'hesitation',
  /** Not double_play / triple_play — those close the at-bat as the plate appearance result (GIDP, etc.). */
  'illegal_pitch',
]);

interface AtBat {
  batterId: number | null;
  batterName: string;
  result: GameEvent | null;
  pitches: GameEvent[];
  betweenEvents: GameEvent[];
  inning: number;
  half: string;
}

interface GameData {
  id: number;
  homeTeamId: number;
  awayTeamId: number;
  homeTeamName: string;
  awayTeamName: string;
  homeTeamShortName?: string | null;
  awayTeamShortName?: string | null;
  homeTeamLogoUrl?: string | null;
  awayTeamLogoUrl?: string | null;
  homeScore: number;
  awayScore: number;
  status: string;
  currentInning: number;
  currentHalf: string;
  currentOuts: number;
  venue: string;
  umpire?: string | null;
  officialScorer?: string | null;
  scheduledAt: string;
  /** Set on a youth age group. Pitching lines and the overlay pitcher are omitted. */
  coachPitch?: boolean;
}

function ScoreboardTeamLogo({
  logoUrl,
}: {
  logoUrl?: string | null;
}) {
  const wrap = 'flex h-5 w-5 shrink-0 items-center justify-center';
  const src = resolveTeamLogoUrl(logoUrl);
  if (!src) return null;
  return <img src={src} alt="" className={`${wrap} object-contain`} />;
}

interface GameEvent {
  id: number;
  eventNumber: number;
  eventType: string;
  inning: number;
  half: string;
  batterId: number | null;
  pitcherId: number | null;
  rbi: number;
  runsScored: number;
  outsRecorded: number;
  eventDetail: string | null;
  fieldingSequence: string | null;
  runnerFirstId: number | null;
  runnerSecondId: number | null;
  runnerThirdId: number | null;
  runnersScored: number[];
  batterName: string | null;
  batterBats?: string | null;
  pitcherName: string | null;
  runnerFirstName: string | null;
  runnerSecondName: string | null;
  runnerThirdName: string | null;
  runnersScoredNames: string[];
  balls: number;
  strikes: number;
  runnerScoredReasons?: string[] | null;
  errorsOnPlay?: number | null;
  errorFielderIds?: number[];
  hitType?: string | null;
  hitLocationX?: number | null;
  hitLocationY?: number | null;
  hitHardness?: string | null;
}

interface LineupEntry {
  playerId: number;
  teamId: number;
  battingOrder: number;
  position: number;
  isStarter: boolean;
  isActive: boolean;
  firstName: string;
  lastName: string;
}

interface BattingBoxScore {
  playerId: number;
  teamId: number;
  plateAppearances: number;
  atBats: number;
  hits: number;
  singles: number;
  doubles: number;
  triples: number;
  homeRuns: number;
  rbi: number;
  runs: number;
  walks: number;
  strikeouts: number;
  stolenBases: number;
  firstName: string;
  lastName: string;
  hitByPitch?: number;
  sacrificeFlies?: number;
  sacrificeBunts?: number;
  caughtStealing?: number;
  groundOuts?: number;
  flyOuts?: number;
  groundedIntoDoublePlays?: number;
  intentionalWalks?: number;
  reachedOnError?: number;
  totalBases?: number;
  buntSingles?: number;
  strikeoutsLooking?: number;
  strikeoutsSwinging?: number;
  pickedOff?: number;
  fieldersChoice?: number;
  catcherInterference?: number;
  groundedIntoTriplePlay?: number;
}

function pickBattingStat(
  status: string,
  box: BattingBoxScore | undefined,
  live: PlayerGameBattingCounts | undefined,
  key: keyof PlayerGameBattingCounts,
): number {
  const liveV = live?.[key];
  const boxV = box?.[key as keyof BattingBoxScore];
  const bNum = typeof boxV === 'number' && !Number.isNaN(boxV) ? boxV : undefined;
  if (status === 'live') return (liveV ?? bNum ?? 0) as number;
  return (bNum ?? liveV ?? 0) as number;
}

interface PitchingBoxScore {
  playerId: number;
  teamId: number;
  inningsPitched: string;
  hits: number;
  runs: number;
  earnedRuns: number;
  walks: number;
  strikeouts: number;
  homeRuns: number;
  pitchesThrown: number | null;
  balls: number | null;
  strikes: number | null;
  decision: string | null;
  isStarter: boolean;
  firstName: string;
  lastName: string;
  hitBatters?: number;
  battersFaced?: number;
  balks?: number;
  intentionalWalks?: number;
  groundOuts?: number;
  flyOuts?: number;
  wildPitches?: number;
  gameScore?: number | null;
  strikeoutsLooking?: number;
  strikeoutsSwinging?: number;
}

interface SeasonContext {
  batting: {
    playerId: number; atBats: number; hits: number; walks: number; homeRuns: number;
    rbi: number; runs: number; strikeouts: number; stolenBases: number;
    hitByPitch: number; sacrificeFlies: number; totalBases: number;
    avg: string | null; obp: string | null; slg: string | null; ops: string | null;
  }[];
  pitching: { playerId: number; era: string | null; wins: number; losses: number; strikeouts: number }[];
}

type Tab = 'plays' | 'boxscore' | 'pitching';

interface LiveGameClientProps {
  gameId: number;
  initialData: any;
  initialEvents: unknown[] | null;
  initialLineups: LineupEntry[] | null;
  initialBatting: BattingBoxScore[] | null;
  initialSeasonCtx: SeasonContext;
}

export function LiveGameClient({
  gameId, initialData, initialEvents, initialLineups,
  initialBatting, initialSeasonCtx,
}: LiveGameClientProps) {
  const apiBase = useApiBase();
  const { locale, messages: m } = useI18n();
  const [game, setGame] = useState<GameData | null>(initialData);
  const [events, setEvents] = useState<GameEvent[]>(() => normalizeGameEvents(initialEvents) as GameEvent[]);
  const [lineups, setLineups] = useState<LineupEntry[]>(initialLineups ?? []);
  const [battingBox, setBattingBox] = useState<BattingBoxScore[]>(initialBatting ?? []);
  const [pitchingBox, setPitchingBox] = useState<PitchingBoxScore[]>([]);
  const [pendingPitching, setPendingPitching] = useState(true);
  const seasonCtx = initialSeasonCtx;
  const [tab, setTab] = useState<Tab>('plays');
  const currentTab = useRef(tab);
  currentTab.current = tab;
  const [playMode, setPlayMode] = useState<'compact' | 'expanded'>('compact');
  const [replayOn, setReplayOn] = useState(false);
  const [replayCode, setReplayCode] = useState<Awaited<ReturnType<typeof loadReplay>> | null>(null);
  const [replayFailed, setReplayFailed] = useState(false);
  const GameReplayPanel = replayCode?.GameReplayPanel;
  useEffect(() => {
    if (!replayOn || replayCode) return;
    let cancelled = false;
    loadReplay().then(
      code => { if (!cancelled) setReplayCode(code); },
      () => {
        if (cancelled) return;
        setReplayFailed(true);
        setReplayOn(false);
      },
    );
    return () => { cancelled = true; };
  }, [replayOn, replayCode]);
  const playListRef = useRef<HTMLDivElement>(null);
  const [replayJump, setReplayJump] = useState<{ eventId: number; nonce: number } | null>(null);
  const [replayCursor, setReplayCursor] = useState<ReplayCursor | null>(null);
  const onReplayCursor = useCallback((cursor: ReplayCursor | null) => {
    setReplayCursor(cursor);
  }, []);
  const socketGameId = !game || game.status === 'final' || game.status === 'cancelled' ? null : gameId;
  const { connected, gameState: socketState, gameStatus, updateSeq, fullUpdateSeq, isFinal, viewerCount } = useGameSocket(socketGameId, apiBase);
  const gameState = connected ? socketState : null;
  const currentStatus = (connected ? gameStatus : null) ?? game?.status;
  const coreRequest = useRef<AbortController | null>(null);
  const boxRequests = useRef<Partial<Record<'boxscore' | 'pitching', AbortController>>>({});

  const refreshBox = useCallback(async (section: Tab) => {
    if (section === 'plays') return;
    boxRequests.current[section]?.abort();
    const request = new AbortController();
    boxRequests.current[section] = request;
    const endpoint = section === 'pitching' ? 'pitching-boxscore' : 'boxscore';
    const rows = await fetchPublicJsonArray(`/api/proxy/public/games/${gameId}/${endpoint}`, request.signal);
    if (request.signal.aborted) return;
    if (section === 'pitching') {
      if (rows !== null) setPitchingBox(rows);
      setPendingPitching(false);
    } else if (rows !== null) setBattingBox(rows);
  }, [gameId]);

  const fullRefreshPending = useRef(false);
  const refreshCore = useCallback(async (eventsOnly = false) => {
    // A newer refresh can supersede an in-flight one, but must carry along
    // any game/lineup refresh that hasn't finished yet.
    const full = !eventsOnly || fullRefreshPending.current;
    fullRefreshPending.current = full;
    coreRequest.current?.abort();
    const request = new AbortController();
    coreRequest.current = request;
    const path = `/api/proxy/public/games/${gameId}`;
    const [gData, evts, lineupRows] = await Promise.all([
      full ? fetch(path, { cache: 'no-store', signal: request.signal })
        .then(async (r) => (r.ok ? r.json() : null))
        .catch(() => null) : null,
      fetchPublicGameEvents(gameId, request.signal),
      full ? fetchPublicJsonArray(`${path}/lineups`, request.signal) : null,
    ]);
    if (request.signal.aborted) return;
    fullRefreshPending.current = full && (!gData?.id || lineupRows === null);
    if (gData?.id) setGame(gData);
    if (evts !== null) setEvents(normalizeGameEvents(evts) as GameEvent[]);
    if (lineupRows !== null) setLineups(lineupRows);
  }, [gameId]);

  useEffect(() => () => {
    coreRequest.current?.abort();
    boxRequests.current.boxscore?.abort();
    boxRequests.current.pitching?.abort();
  }, []);

  // The plays tab never needs a box score, except official hit totals once a game ends.
  useEffect(() => { void refreshBox(tab); }, [tab, refreshBox]);
  useEffect(() => {
    if (game?.status === 'final' && (initialData?.status !== 'final' || initialBatting === null)) {
      void refreshBox('boxscore');
    }
  }, [game?.status, initialData?.status, initialBatting, refreshBox]);

  // Recover once from a partial server response, without refetching a valid empty game.
  useEffect(() => {
    if (!initialData || initialEvents === null || initialLineups === null) void refreshCore();
  }, [initialData, initialEvents, initialLineups, refreshCore]);

  const lastFullUpdate = useRef(0);
  const refreshVisible = useCallback(() => {
    void refreshCore();
    void refreshBox(currentTab.current);
  }, [refreshCore, refreshBox]);

  // Catch up on connection, reconnection or returning to a hidden live tab.
  useEffect(() => {
    if (!connected) return;
    const catchUp = () => {
      if (!document.hidden) refreshVisible();
    };
    catchUp();
    document.addEventListener('visibilitychange', catchUp);
    return () => document.removeEventListener('visibilitychange', catchUp);
  }, [connected, refreshVisible]);

  useEffect(() => {
    if (!updateSeq) return;
    const timer = setTimeout(() => {
      if (document.hidden && connected && !isFinal) return;
      const full = !connected || isFinal || lastFullUpdate.current !== fullUpdateSeq;
      lastFullUpdate.current = fullUpdateSeq;
      void refreshCore(!full);
      if (full || currentTab.current === 'pitching') void refreshBox(currentTab.current);
    }, 1500);
    return () => clearTimeout(timer);
  }, [updateSeq, fullUpdateSeq, connected, isFinal, refreshCore, refreshBox]);

  const needsLivePolling = currentStatus === 'live' && !isFinal && !connected;
  usePollingWhenVisible(refreshVisible, 8000, needsLivePolling);

  const displayScore = {
    home: gameState?.homeScore ?? game?.homeScore ?? 0,
    away: gameState?.awayScore ?? game?.awayScore ?? 0,
  };
  const displayInning = gameState?.inning ?? game?.currentInning ?? 1;
  const displayHalf = gameState?.half ?? game?.currentHalf ?? 'top';
  const displayOuts = gameState?.outs ?? game?.currentOuts ?? 0;
  const displayBases = gameState?.bases ?? { first: null, second: null, third: null };

  // Compute linescore from events as fallback (for final games without WebSocket)
  const evtLineScore = useMemo(() => {
    const home: number[] = [];
    const away: number[] = [];
    for (const e of events) {
      if (e.eventType === 'pitch' || e.eventType === 'end_half_inning') continue;
      if (e.eventType === 'substitution') continue;
      if (e.eventType === 'adjust_score') {
        let detail: { homeDelta?: number; awayDelta?: number } = {};
        try {
          detail = JSON.parse(e.eventDetail || '{}') as typeof detail;
        } catch { /* ignore */ }
        const hd = Number(detail.homeDelta) || 0;
        const ad = Number(detail.awayDelta) || 0;
        const idx = e.inning - 1;
        if (hd !== 0) {
          while (home.length <= idx) home.push(0);
          home[idx] += hd;
        }
        if (ad !== 0) {
          while (away.length <= idx) away.push(0);
          away[idx] += ad;
        }
        continue;
      }
      const runs = e.runsScored ?? 0;
      if (runs === 0) continue;
      const idx = e.inning - 1;
      if (e.half === 'top') {
        while (away.length <= idx) away.push(0);
        away[idx] += runs;
      } else {
        while (home.length <= idx) home.push(0);
        home[idx] += runs;
      }
    }
    return { home, away };
  }, [events]);

  const lineBounds = useMemo(
    () =>
      boundsFromEvents(
        events.map((e) => ({
          inning: e.inning ?? null,
          half: e.half ?? null,
          eventType: e.eventType,
        })),
      ),
    [events],
  );

  const viewAsFinal = isFinal || game?.status === 'final';

  const displayLineScores = useMemo(() => {
    // Socket state is the latest run totals, but it also pre-fills the next
    // half with 0. Played vs not-yet-reached is decided from the inning, not
    // from how long those arrays happen to be. Event totals cover the first
    // paint, before a game:update arrives.
    const awayScoring = gameState?.awayLineScore ?? evtLineScore.away;
    const homeScoring = gameState?.homeLineScore ?? evtLineScore.home;
    return buildPublicLineScores({
      awayScoring,
      homeScoring,
      bounds: lineBounds,
      gameStatus: viewAsFinal ? 'final' : (currentStatus ?? 'scheduled'),
      isFinalized: viewAsFinal && !!(game as { isFinalized?: boolean })?.isFinalized,
      awayRuns: displayScore.away,
      homeRuns: displayScore.home,
      // Live inning comes from the socket. A final game must not invent "top of
      // the 1st" when the stored half is missing — that would turn a played
      // home 9th into the walk-off X.
      currentInning: viewAsFinal ? (game?.currentInning ?? null) : displayInning,
      currentHalf: viewAsFinal ? (game?.currentHalf ?? null) : displayHalf,
    });
  }, [viewAsFinal, evtLineScore, lineBounds, game, gameState, currentStatus, displayScore.away, displayScore.home, displayInning, displayHalf]);

  const awayLineScore = displayLineScores.awayLineScore;
  const homeLineScore = displayLineScores.homeLineScore;
  const maxInnings = viewAsFinal
    ? Math.max(homeLineScore.length, awayLineScore.length, 1)
    : Math.max(homeLineScore.length, awayLineScore.length, displayInning, 1);

  // Compute team error counts from scorer-confirmed errors, including runner advances on error.
  const errorCounts = useMemo(() => {
    let awayErrors = 0;
    let homeErrors = 0;
    for (const e of events) {
      const errors = Number(e.errorsOnPlay ?? 0) || 0;
      if (errors > 0) {
        // Errors are charged to the fielding team (opposite of batting team)
        if (e.half === 'top') homeErrors += errors; // top = away batting, home fielding
        else awayErrors += errors; // bot = home batting, away fielding
      }
    }
    return { home: homeErrors, away: awayErrors };
  }, [events]);

  const positionMapsByEvent = useMemo(
    () =>
      buildPositionMapsByEvent(
        events.map((e) => ({
          id: e.id,
          eventNumber: e.eventNumber,
          eventType: e.eventType,
          eventDetail: e.eventDetail ?? null,
        })),
        lineups.map((l) => ({
          playerId: l.playerId,
          teamId: l.teamId,
          position: l.position,
          isActive: l.isActive,
        })),
      ),
    [events, lineups],
  );

  const status = isFinal ? 'final' : (currentStatus ?? 'scheduled');

  // Group events by at-bat for play-by-play
  const groupedAtBats = useMemo(() => {
    const groups: { key: string; inning: number; half: string; atBats: AtBat[] }[] = [];
    const filtered = events.filter(e => e.eventType !== 'end_half_inning');
    let currentAB: AtBat | null = null;

    for (const evt of filtered) {
      const key = `${evt.half}-${evt.inning}`;
      let group = groups.find(g => g.key === key);
      if (!group) {
        group = { key, inning: evt.inning, half: evt.half, atBats: [] };
        groups.push(group);
        if (currentAB) { /* close previous AB when inning changes */ currentAB = null; }
      }

      if (evt.eventType === 'adjust_score') {
        group.atBats.push({
          batterId: null,
          batterName: m.game.scoreCorrection,
          result: evt,
          pitches: [],
          betweenEvents: [],
          inning: evt.inning,
          half: evt.half,
        });
        currentAB = null;
        continue;
      }

      if (evt.eventType === 'substitution') {
        group.atBats.push({
          batterId: null,
          batterName: m.game.substitution,
          result: evt,
          pitches: [],
          betweenEvents: [],
          inning: evt.inning,
          half: evt.half,
        });
        currentAB = null;
        continue;
      }

      if (evt.eventType === 'place_runner_second') {
        const rnm = evt.runnerSecondName?.trim() || m.game.runnerOnSecond;
        group.atBats.push({
          batterId: evt.runnerSecondId ?? null,
          batterName: rnm,
          result: evt,
          pitches: [],
          betweenEvents: [],
          inning: evt.inning,
          half: evt.half,
        });
        currentAB = null;
        continue;
      }

      if (evt.eventType === 'pitch') {
        if (!currentAB) {
          currentAB = { batterId: evt.batterId, batterName: evt.batterName || m.game.unknown, result: null, pitches: [], betweenEvents: [], inning: evt.inning, half: evt.half };
          group.atBats.push(currentAB);
        }
        currentAB.pitches.push(evt);
      } else if (RUNNER_EVENT_TYPES.has(evt.eventType)) {
        if (currentAB) {
          currentAB.betweenEvents.push(evt);
        } else {
          group.atBats.push({
            batterId: evt.batterId,
            batterName: evt.batterName || m.game.unknown,
            result: null,
            pitches: [],
            betweenEvents: [evt],
            inning: evt.inning,
            half: evt.half,
          });
        }
      } else {
        if (!currentAB) {
          currentAB = { batterId: evt.batterId, batterName: evt.batterName || m.game.unknown, result: null, pitches: [], betweenEvents: [], inning: evt.inning, half: evt.half };
          group.atBats.push(currentAB);
        }
        currentAB.result = evt;
        currentAB = null; // close at-bat
      }
    }
    // Reverse: latest inning first, latest at-bat first within each inning
    for (const g of groups) g.atBats.reverse();
    return groups.reverse();
  }, [events, m]);

  const replayScript = useMemo(() => replayOn && replayCode ? replayCode.buildReplayScript(events, game ? {
    homeTeamId: game.homeTeamId,
    awayTeamId: game.awayTeamId,
    lineups: lineups.flatMap((entry) => (
      entry.playerId == null
        ? []
        : [{
          playerId: entry.playerId,
          teamId: entry.teamId,
          position: entry.position ?? null,
          isActive: entry.isActive,
          firstName: entry.firstName ?? '',
          lastName: entry.lastName ?? '',
        }]
    )),
  } : undefined) : null, [events, game, lineups, replayOn, replayCode]);
  const replayStarts = useMemo(() => new Map(
    replayScript?.plays.map((play) => [play.id, play.eventIds[0]]),
  ), [replayScript]);
  const jumpToReplay = (eventId: number | null) => {
    if (!replayOn || eventId == null) return;
    setReplayJump((previous) => ({ eventId, nonce: (previous?.nonce ?? 0) + 1 }));
  };

  // Full batting lines from events (same rules as finalize-game / player_game_batting).
  const liveBattingMap = useMemo((): Record<number, PlayerGameBattingCounts> => {
    if (!game) return {};
    const playerTeamMap = new Map<number, number>();
    for (const entry of lineups) {
      if (!entry.isActive || entry.playerId == null) continue;
      playerTeamMap.set(entry.playerId, entry.teamId);
    }
    for (const entry of lineups) {
      if (entry.playerId == null) continue;
      if (!playerTeamMap.has(entry.playerId)) playerTeamMap.set(entry.playerId, entry.teamId);
    }
    const m = computePlayerGameBattingLinesFromEvents({
      events: events.map((e) => ({
        id: e.id,
        eventNumber: e.eventNumber,
        eventType: e.eventType,
        half: e.half,
        batterId: e.batterId,
        rbi: e.rbi,
        outsRecorded: e.outsRecorded,
        runnersScored: e.runnersScored,
        runnerFirstId: e.runnerFirstId,
        runnerSecondId: e.runnerSecondId,
        runnerThirdId: e.runnerThirdId,
        hitType: e.hitType ?? null,
        isDeleted: (e as { isDeleted?: boolean }).isDeleted,
      })),
      homeTeamId: game.homeTeamId,
      awayTeamId: game.awayTeamId,
      playerTeamMap,
    });
    const out: Record<number, PlayerGameBattingCounts> = {};
    for (const [pid, line] of m) out[pid] = line;
    return out;
  }, [events, game, lineups]);

  // Season stats map
  const seasonBattingMap = useMemo(() => {
    const m: Record<number, typeof seasonCtx.batting[0]> = {};
    for (const s of seasonCtx.batting) m[s.playerId] = s;
    return m;
  }, [seasonCtx.batting]);

  const seasonPitchingMap = useMemo(() => {
    const m: Record<number, typeof seasonCtx.pitching[0]> = {};
    for (const s of seasonCtx.pitching) m[s.playerId] = s;
    return m;
  }, [seasonCtx.pitching]);

  // Lineups organized by team
  const homeLineup = useMemo(() =>
    lineups.filter(l => l.teamId === game?.homeTeamId && l.battingOrder > 0)
      .sort((a, b) => {
        if (a.battingOrder !== b.battingOrder) return a.battingOrder - b.battingOrder;
        if (a.isStarter !== b.isStarter) return a.isStarter ? -1 : 1;
        return a.playerId - b.playerId;
      }), [lineups, game]);
  const awayLineup = useMemo(() =>
    lineups.filter(l => l.teamId === game?.awayTeamId && l.battingOrder > 0)
      .sort((a, b) => {
        if (a.battingOrder !== b.battingOrder) return a.battingOrder - b.battingOrder;
        if (a.isStarter !== b.isStarter) return a.isStarter ? -1 : 1;
        return a.playerId - b.playerId;
      }), [lineups, game]);

  // Build live pitching stats from events (same R/ER rules as finalizeGame — @lbss/shared)
  const livePitchingMap = useMemo(() => {
    if (game?.coachPitch) return {};
    const pitcherTeamById = new Map<number, number>();
    const eventsWithPitchers = events.map(e => {
      const fieldingTeamId = e.half === 'top' ? game?.homeTeamId : game?.awayTeamId;
      const inferredPitcherId =
        e.pitcherId ??
        (fieldingTeamId != null ? positionMapsByEvent.get(e.id)?.get(fieldingTeamId)?.get(1) ?? null : null);
      if (inferredPitcherId && fieldingTeamId != null) pitcherTeamById.set(inferredPitcherId, fieldingTeamId);
      return { ...e, pitcherId: inferredPitcherId };
    });
    const agg = aggregatePitchingStatsByPitcher(
      eventsWithPitchers.map(e => ({
        eventNumber: e.eventNumber,
        eventType: e.eventType,
        inning: e.inning,
        half: e.half,
        pitcherId: e.pitcherId,
        batterId: e.batterId,
        runsScored: e.runsScored,
        outsRecorded: e.outsRecorded,
        runnerScoredReasons: e.runnerScoredReasons ?? null,
        errorsOnPlay: e.errorsOnPlay ?? null,
        eventDetail: e.eventDetail,
        hitType: e.hitType ?? null,
        runnerFirstId: e.runnerFirstId,
        runnerSecondId: e.runnerSecondId,
        runnerThirdId: e.runnerThirdId,
        runnersScored: e.runnersScored,
      })),
    );
    const map: Record<
      number,
      {
        ip: number;
        outs: number;
        h: number;
        r: number;
        er: number;
        bb: number;
        k: number;
        hr: number;
        np: number;
        balls: number;
        strikes: number;
        teamId: number;
        kc: number;
        ks: number;
        hb: number;
        wp: number;
        bf: number;
        balks: number;
        ibb: number;
        gsc: number;
      }
    > = {};
    for (const [pid, a] of agg) {
      const pLineup = lineups.find(l => l.playerId === pid);
      const outs = a.outsRecorded;
      map[pid] = {
        ip: inningsFromOuts(outs),
        outs,
        h: a.hitsAllowed,
        r: a.runsAllowed,
        er: a.earnedRuns,
        bb: a.walksAllowed,
        k: a.strikeouts,
        hr: a.homeRunsAllowed,
        np: a.pitchesThrown,
        balls: a.balls,
        strikes: a.strikes,
        teamId: pLineup?.teamId ?? pitcherTeamById.get(pid) ?? 0,
        kc: a.strikeoutsLooking,
        ks: a.strikeoutsSwinging,
        hb: a.hitBatters,
        wp: a.wildPitches,
        bf: a.battersFaced,
        balks: a.balks,
        ibb: a.intentionalWalks,
        gsc: Math.max(0, Math.round(50 + outs - 2 * (a.hitsAllowed + a.walksAllowed) - a.earnedRuns + a.strikeouts)),
      };
    }
    return map;
  }, [events, game, lineups, positionMapsByEvent]);

  const homePitching = useMemo(() => {
    if (game?.coachPitch) return [];
    const finalized = pitchingBox.filter(p => p.teamId === game?.homeTeamId);
    if (status === 'final' && finalized.length > 0) {
      return finalized.map(p => {
        const live = livePitchingMap[p.playerId];
        if (!live) return { ...p };
        const b = live.balls;
        const s = live.strikes;
        const fromParts = b + s;
        const pitchesThrown =
          fromParts > 0 ? fromParts : live.np > 0 ? live.np : p.pitchesThrown ?? null;
        return { ...p, pitchesThrown, balls: b, strikes: s };
      });
    }
    return Object.entries(livePitchingMap)
      .filter(([, v]) => v.teamId === game?.homeTeamId)
      .map(([pid, v]) => {
        const p = lineups.find(l => l.playerId === Number(pid));
        return { playerId: Number(pid), teamId: v.teamId, inningsPitched: String(v.ip), hits: v.h, runs: v.r, earnedRuns: v.er, walks: v.bb, strikeouts: v.k, homeRuns: v.hr, pitchesThrown: v.np, balls: v.balls, strikes: v.strikes, decision: null, isStarter: !!p?.isStarter, firstName: p?.firstName || '', lastName: p?.lastName || '', strikeoutsLooking: v.kc, strikeoutsSwinging: v.ks, hitBatters: v.hb, wildPitches: v.wp, battersFaced: v.bf, balks: v.balks, intentionalWalks: v.ibb, gameScore: v.gsc } as PitchingBoxScore;
      });
  }, [pitchingBox, game, livePitchingMap, lineups, status]);

  const awayPitching = useMemo(() => {
    if (game?.coachPitch) return [];
    const finalized = pitchingBox.filter(p => p.teamId === game?.awayTeamId);
    if (status === 'final' && finalized.length > 0) {
      return finalized.map(p => {
        const live = livePitchingMap[p.playerId];
        if (!live) return { ...p };
        const b = live.balls;
        const s = live.strikes;
        const fromParts = b + s;
        const pitchesThrown =
          fromParts > 0 ? fromParts : live.np > 0 ? live.np : p.pitchesThrown ?? null;
        return { ...p, pitchesThrown, balls: b, strikes: s };
      });
    }
    return Object.entries(livePitchingMap)
      .filter(([, v]) => v.teamId === game?.awayTeamId)
      .map(([pid, v]) => {
        const p = lineups.find(l => l.playerId === Number(pid));
        return { playerId: Number(pid), teamId: v.teamId, inningsPitched: String(v.ip), hits: v.h, runs: v.r, earnedRuns: v.er, walks: v.bb, strikeouts: v.k, homeRuns: v.hr, pitchesThrown: v.np, balls: v.balls, strikes: v.strikes, decision: null, isStarter: !!p?.isStarter, firstName: p?.firstName || '', lastName: p?.lastName || '', strikeoutsLooking: v.kc, strikeoutsSwinging: v.ks, hitBatters: v.hb, wildPitches: v.wp, battersFaced: v.bf, balks: v.balks, intentionalWalks: v.ibb, gameScore: v.gsc } as PitchingBoxScore;
      });
  }, [pitchingBox, game, livePitchingMap, lineups, status]);

  const homeBatting = useMemo(() =>
    battingBox.filter(b => b.teamId === game?.homeTeamId), [battingBox, game]);
  const awayBatting = useMemo(() =>
    battingBox.filter(b => b.teamId === game?.awayTeamId), [battingBox, game]);

  const awayTeamHitsDisplay = useMemo(() => {
    const rows =
      awayLineup.length > 0
        ? awayLineup
        : awayBatting.map((b) => ({
            playerId: b.playerId,
            teamId: b.teamId,
            battingOrder: 0,
            position: 0,
            isStarter: true,
            isActive: true,
            firstName: b.firstName,
            lastName: b.lastName,
          }));
    const bmap = Object.fromEntries(awayBatting.map((b) => [b.playerId, b]));
    return rows.reduce(
      (s, p) => s + pickBattingStat(status, bmap[p.playerId], liveBattingMap[p.playerId], 'hits'),
      0,
    );
  }, [awayLineup, awayBatting, liveBattingMap, status]);

  const homeTeamHitsDisplay = useMemo(() => {
    const rows =
      homeLineup.length > 0
        ? homeLineup
        : homeBatting.map((b) => ({
            playerId: b.playerId,
            teamId: b.teamId,
            battingOrder: 0,
            position: 0,
            isStarter: true,
            isActive: true,
            firstName: b.firstName,
            lastName: b.lastName,
          }));
    const bmap = Object.fromEntries(homeBatting.map((b) => [b.playerId, b]));
    return rows.reduce(
      (s, p) => s + pickBattingStat(status, bmap[p.playerId], liveBattingMap[p.playerId], 'hits'),
      0,
    );
  }, [homeLineup, homeBatting, liveBattingMap, status]);

  if (!game) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-text-muted">{m.game.notFound}</div>
      </div>
    );
  }

  const fmtPbpCtx = { homeTeamId: game.homeTeamId, awayTeamId: game.awayTeamId };

  const fmtAvg = (h: number, ab: number) => ab > 0 ? (h / ab).toFixed(3) : '—';
  const fmtOps = (h: number, ab: number, bb: number, hbp: number, sf: number, tb: number) => {
    const obpDenom = ab + bb + hbp + sf;
    const obp = obpDenom > 0 ? (h + bb + hbp) / obpDenom : 0;
    const slg = ab > 0 ? tb / ab : 0;
    return (obp + slg) > 0 ? (obp + slg).toFixed(3) : '—';
  };

  const renderBattingTable = (teamName: string, lineup: LineupEntry[], batting: BattingBoxScore[]) => {
    const battingMap: Record<number, BattingBoxScore> = {};
    for (const b of batting) battingMap[b.playerId] = b;

    const rows = lineup.length > 0 ? lineup : batting.map(b => ({
      playerId: b.playerId, teamId: b.teamId, battingOrder: 0, position: 0,
      isStarter: true, isActive: true, firstName: b.firstName, lastName: b.lastName,
    }));

    return (
      <div className="mb-8">
        <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-text-muted">{teamName}</h4>
        <div className="overflow-x-auto overscroll-x-contain">
            <table className="w-full min-w-[920px] text-[11px] whitespace-nowrap font-mono tabular-nums">
              <thead>
                <tr className="border-b border-border text-text-faint">
                  <th className="py-1.5 pl-2 pr-1 text-left w-8">#</th>
                  <th className="min-w-[90px] py-1.5 pr-2 text-left">{m.game.player}</th>
                  <th className="w-7 px-0.5 py-1.5 text-center">{m.game.pos}</th>
                  {['PA','AB','R','H','2B','3B','HR','RBI','BB','HBP','SO','Kc','Ks','SB','CS','SF','SH','BU','GDP','FC','CI','AVG','OPS'].map((h) => (
                    <th key={h} title={getStatAbbreviationMeaning(h, undefined, locale) ?? undefined} className={`px-1 py-1.5 text-center ${h === 'AVG' || h === 'OPS' ? 'w-9 text-text-muted' : 'w-8'}`}>
                      {h === 'SH' ? 'SAC' : h}
                    </th>
                  ))}
                </tr>
              </thead>
            <tbody>
              {rows.map((p, i) => {
                const box = battingMap[p.playerId];
                const live = liveBattingMap[p.playerId];
                const pa = pickBattingStat(status, box, live, 'plateAppearances');
                const ab = pickBattingStat(status, box, live, 'atBats');
                const h = pickBattingStat(status, box, live, 'hits');
                const r = pickBattingStat(status, box, live, 'runs');
                const rbi = pickBattingStat(status, box, live, 'rbi');
                const bb = pickBattingStat(status, box, live, 'walks');
                const so = pickBattingStat(status, box, live, 'strikeouts');
                const hr = pickBattingStat(status, box, live, 'homeRuns');
                const dbl = pickBattingStat(status, box, live, 'doubles');
                const trp = pickBattingStat(status, box, live, 'triples');
                const hbp = pickBattingStat(status, box, live, 'hitByPitch');
                const sf = pickBattingStat(status, box, live, 'sacrificeFlies');
                const sac = pickBattingStat(status, box, live, 'sacrificeBunts');
                const sb = pickBattingStat(status, box, live, 'stolenBases');
                const cs = pickBattingStat(status, box, live, 'caughtStealing');
                const kc = pickBattingStat(status, box, live, 'strikeoutsLooking');
                const ks = pickBattingStat(status, box, live, 'strikeoutsSwinging');
                const b = pickBattingStat(status, box, live, 'buntSingles');
                const gdp = pickBattingStat(status, box, live, 'groundedIntoDoublePlays');
                const fc = pickBattingStat(status, box, live, 'fieldersChoice');
                const ci = pickBattingStat(status, box, live, 'catcherInterference');
                const tb = pickBattingStat(status, box, live, 'totalBases');
                const displayAvg = fmtAvg(h, ab);
                const displayOps = fmtOps(h, ab, bb, hbp, sf, tb);
                return (
                  <tr key={p.playerId} className="border-b border-border-light">
                    <td className="py-1.5 pl-2 pr-1 text-text-faint">{p.isStarter ? (p.battingOrder || i + 1) : ''}</td>
                    <td className={`py-1.5 pr-2 font-sans text-text ${p.isStarter ? 'font-medium' : 'pl-4 text-text-muted'}`}>
                      {p.isStarter ? '' : '↳ '}
                      {p.firstName?.charAt(0)}. {p.lastName}
                    </td>
                    <td className="text-center text-text-faint">{POS_LABELS[p.position] || '—'}</td>
                    <td className="text-center text-text-muted">{pa}</td>
                    <td className="text-center text-text-muted">{ab}</td>
                    <td className="text-center text-text-muted">{r}</td>
                    <td className={`text-center ${h > 0 ? 'font-bold text-text' : 'text-text-muted'}`}>{h}</td>
                    <td className="text-center text-text-muted">{dbl}</td>
                    <td className="text-center text-text-muted">{trp}</td>
                    <td className={`text-center ${hr > 0 ? 'font-bold text-amber-800' : 'text-text-muted'}`}>{hr}</td>
                    <td className={`text-center ${rbi > 0 ? 'font-bold text-text' : 'text-text-muted'}`}>{rbi}</td>
                    <td className="text-center text-text-muted">{bb}</td>
                    <td className="text-center text-text-muted">{hbp}</td>
                    <td className="text-center text-text-muted">{so}</td>
                    <td className="text-center text-text-faint">{kc}</td>
                    <td className="text-center text-text-faint">{ks}</td>
                    <td className="text-center text-text-muted">{sb}</td>
                    <td className="text-center text-text-muted">{cs}</td>
                    <td className="text-center text-text-muted">{sf}</td>
                    <td className="text-center text-text-muted">{sac}</td>
                    <td className="text-center text-text-muted">{b}</td>
                    <td className="text-center text-text-muted">{gdp}</td>
                    <td className="text-center text-text-muted">{fc}</td>
                    <td className="text-center text-text-muted">{ci}</td>
                    <td className="text-center text-[10px] text-text-muted">{displayAvg}</td>
                    <td className="text-center text-[10px] text-text-muted">{displayOps}</td>
                  </tr>
                );
              })}
            </tbody>
            {(() => {
              const sumB = (key: keyof PlayerGameBattingCounts) =>
                rows.reduce(
                  (s, p) => s + pickBattingStat(status, battingMap[p.playerId], liveBattingMap[p.playerId], key),
                  0,
                );
              const tPA = sumB('plateAppearances');
              const tAB = sumB('atBats');
              const tR = sumB('runs');
              const tH = sumB('hits');
              const tDbl = sumB('doubles');
              const tTrp = sumB('triples');
              const tHR = sumB('homeRuns');
              const tRBI = sumB('rbi');
              const tBB = sumB('walks');
              const tHBP = sumB('hitByPitch');
              const tSO = sumB('strikeouts');
              const tKc = sumB('strikeoutsLooking');
              const tKs = sumB('strikeoutsSwinging');
              const tSB = sumB('stolenBases');
              const tCS = sumB('caughtStealing');
              const tSF = sumB('sacrificeFlies');
              const tSAC = sumB('sacrificeBunts');
              const tB = sumB('buntSingles');
              const tGDP = sumB('groundedIntoDoublePlays');
              const tFC = sumB('fieldersChoice');
              const tCI = sumB('catcherInterference');
              const tTB = sumB('totalBases');
              return (
                <tfoot>
                  <tr className="border-t border-border text-text font-bold">
                    <td className="py-1.5 pl-2" colSpan={3}>{m.game.totals}</td>
                    <td className="text-center font-mono">{tPA}</td>
                    <td className="text-center font-mono">{tAB}</td>
                    <td className="text-center font-mono">{tR}</td>
                    <td className="text-center font-mono">{tH}</td>
                    <td className="text-center font-mono">{tDbl}</td>
                    <td className="text-center font-mono">{tTrp}</td>
                    <td className="text-center font-mono">{tHR}</td>
                    <td className="text-center font-mono">{tRBI}</td>
                    <td className="text-center font-mono">{tBB}</td>
                    <td className="text-center font-mono">{tHBP}</td>
                    <td className="text-center font-mono">{tSO}</td>
                    <td className="text-center font-mono">{tKc}</td>
                    <td className="text-center font-mono">{tKs}</td>
                    <td className="text-center font-mono">{tSB}</td>
                    <td className="text-center font-mono">{tCS}</td>
                    <td className="text-center font-mono">{tSF}</td>
                    <td className="text-center font-mono">{tSAC}</td>
                    <td className="text-center font-mono">{tB}</td>
                    <td className="text-center font-mono">{tGDP}</td>
                    <td className="text-center font-mono">{tFC}</td>
                    <td className="text-center font-mono">{tCI}</td>
                    <td className="text-center font-mono text-[10px]">{fmtAvg(tH, tAB)}</td>
                    <td className="text-center font-mono text-[10px]">{fmtOps(tH, tAB, tBB, tHBP, tSF, tTB)}</td>
                  </tr>
                </tfoot>
              );
            })()}
          </table>
        </div>
      </div>
    );
  };

  const pitchSymbol = (evt: GameEvent): 'B' | 'S' | 'F' | 'X' | 'P' => {
    const detail = String(evt.eventDetail || '').toLowerCase();
    if (detail === 'ball') return 'B';
    if (detail === 'foul') return 'F';
    if (detail === 'strike' || detail === 'called_strike' || detail === 'swinging_strike') return 'S';
    if (detail === 'in_play') return 'X';
    return 'P';
  };

  const inningLabel = (half: string, inning: number) => halfFull(locale, half, inning);

  const runnerReasonTag = (eventType: string, fallback?: string | null) => {
    const reason = String(fallback || eventType).toLowerCase();
    if (reason === 'stolen_base') return 'SB';
    if (reason === 'caught_stealing') return 'CS';
    if (reason === 'picked_off') return 'PK';
    if (reason === 'wild_pitch') return 'WP';
    if (reason === 'passed_ball') return 'PB';
    if (reason === 'balk') return 'BK';
    if (reason === 'advance_on_error' || reason === 'error') return 'E';
    if (reason === 'defensive_indifference') return 'DI';
    if (reason === 'on_throw' || reason === 'advance') return 'TH';
    if (reason === 'on_play') return 'play';
    if (reason === 'held') return 'held';
    return reason.replace(/_/g, ' ');
  };

  const shortenBaseText = (text: string) =>
    text
      .replace(/\b1st\b/gi, '1B')
      .replace(/\b2nd\b/gi, '2B')
      .replace(/\b3rd\b/gi, '3B')
      .replace(/\bhome\b/gi, 'home');

  const compactRunnerEventSummary = (evt: GameEvent) => {
    const detail = evt.eventDetail || '';
    const movement = detail.includes(': ') ? detail.substring(detail.indexOf(': ') + 2) : '';
    const tag = runnerReasonTag(evt.eventType);
    const suffix = tag ? ` (${tag})` : '';

    if (movement) {
      return movement
        .split(',')
        .map((part) => {
          const trimmed = shortenBaseText(part.trim());
          const partTag = /\bstays?\b/i.test(trimmed) ? 'held' : tag;
          return `${trimmed}${partTag ? ` (${partTag})` : ''}`;
        })
        .filter(Boolean)
        .join(', ');
    }

    const formatted = formatPlayByPlay(evt, fmtPbpCtx).title;
    return formatted ? `${formatted}${suffix}` : '';
  };

  const compactRunnerSummary = (ab: AtBat) => {
    const entries: string[] = [];
    for (const re of ab.betweenEvents) {
      const title = compactRunnerEventSummary(re);
      if (title) entries.push(title);
    }
    const resultReasons = ab.result?.runnerScoredReasons ?? [];
    const scoredNames = ab.result?.runnersScoredNames ?? [];
    if (scoredNames.length > 0 && resultReasons.some((reason) => reason && reason !== 'on_play')) {
      for (let i = 0; i < scoredNames.length; i++) {
        entries.push(`${scoredNames[i]} scores (${runnerReasonTag(ab.result!.eventType, resultReasons[i])})`);
      }
    }
    return entries.length > 0 ? fill(m.game.runners, { notes: entries.join('; ') }) : '';
  };

  const PitchLetterStrip = ({ symbols, max = 24 }: { symbols: ('B' | 'S' | 'F' | 'X' | 'P')[]; max?: number }) => {
    const truncated = symbols.length > max;
    const slice = truncated ? symbols.slice(0, max) : symbols;
    return (
      <span className="font-mono text-xs tracking-wider text-text-muted">
        {slice.join(' ')}
        {truncated ? ' …' : ''}
      </span>
    );
  };

  const pitchLabel = (evt?: GameEvent | null) => {
    const detail = String(evt?.eventDetail || '').toLowerCase();
    if (detail === 'ball') return m.game.ball;
    if (detail === 'called_strike') return m.game.calledStrike;
    if (detail === 'swinging_strike') return m.game.swingingStrike;
    if (detail === 'strike') return m.game.strike;
    if (detail === 'foul') return m.game.foul;
    if (detail === 'in_play') return m.game.inPlay;
    if (!evt) return m.game.pitch;
    return detail ? detail.replace(/_/g, ' ') : m.game.pitch;
  };

  const derivePitchBreakdown = (ab: AtBat) => {
    const runnerEventsSorted = [...ab.betweenEvents].sort((a, b) => a.eventNumber - b.eventNumber);
    const pitchEventsSorted = [...ab.pitches].sort((a, b) => a.eventNumber - b.eventNumber);
    const rows: { pitchNo: number; label: string; count: string; eventId: number | null; runnerNotes: { text: string; eventId: number }[] }[] = [];
    let balls = 0;
    let strikes = 0;

    for (let i = 0; i < pitchEventsSorted.length; i++) {
      const pitchEvt = pitchEventsSorted[i];
      const nextPitch = pitchEventsSorted[i + 1];
      const d = String(pitchEvt.eventDetail || '').toLowerCase();
      if (d === 'ball') balls = Math.min(3, balls + 1);
      else if (d === 'foul') strikes = Math.min(2, strikes + 1);
      else if (d === 'strike' || d === 'called_strike' || d === 'swinging_strike') strikes = Math.min(2, strikes + 1);

      const runnerNotes = runnerEventsSorted
        .filter(re => re.eventNumber > pitchEvt.eventNumber && (!nextPitch || re.eventNumber < nextPitch.eventNumber))
        .map(re => ({ text: formatPlayByPlay(re, fmtPbpCtx).title, eventId: re.id }));

      rows.push({
        pitchNo: i + 1,
        label: pitchLabel(pitchEvt),
        count: `${balls}-${strikes}`,
        eventId: pitchEvt.id,
        runnerNotes,
      });
    }

    if (!ab.result) {
      return { rows, finalCount: `${balls}-${strikes}` };
    }

    const r = ab.result;
    const title = formatPlayByPlay(r, fmtPbpCtx).title;
    const resultType = r.eventType;
    const n = pitchEventsSorted.length;

    const walkLike = new Set(['walk', 'intentional_walk', 'hit_by_pitch', 'catcher_obstruction', 'catcher_interference']);
    const strikeoutLike = new Set([
      'strikeout', 'strikeout_swinging', 'strikeout_looking', 'caught_foul_tip', 'bunt_foul',
      'dropped_third_strike_out', 'dropped_third_strike', 'wild_pitch_third_strike',
    ]);
    const hitLike = new Set([
      'single', 'bunt_single', 'double', 'triple', 'home_run', 'inside_park_hr', 'ground_rule_double',
    ]);
    const inPlayOutLike = new Set([
      'ground_out', 'fly_out', 'line_out', 'pop_out', 'bunt_out', 'foul_out', 'fielders_choice',
      'sacrifice_fly', 'sacrifice_bunt', 'infield_fly', 'double_play', 'triple_play',
      'error', 'sac_bunt_error', 'sac_fly_error', 'advance_on_error',
      'hit_by_batted_ball', 'runner_interference_batter', 'offensive_interference_batter',
      'batting_out_of_turn', 'fan_interference', 'thrown_bat', 'out_of_box', 'left_base_path_batter', 'other_out',
    ]);

    const replaceLastRow = (label: string, eventId: number) => {
      if (rows.length === 0) return;
      const last = rows[rows.length - 1];
      rows[rows.length - 1] = { ...last, label, eventId };
    };

    const appendRow = (pitchNo: number, label: string, eventId: number | null) => {
      rows.push({
        pitchNo,
        label,
        count: `${balls}-${strikes}`,
        eventId,
        runnerNotes: [],
      });
    };

    if (walkLike.has(resultType)) {
      if (n === 0) {
        appendRow(1, title, r.id);
      } else {
        const last = pitchEventsSorted[n - 1];
        const d = String(last.eventDetail || '').toLowerCase();
        const allBalls = pitchEventsSorted.every(p => String(p.eventDetail || '').toLowerCase() === 'ball');
        if (d === 'ball') {
          if (n === 3 && allBalls) {
            appendRow(4, title, r.id);
          } else {
            replaceLastRow(title, r.id);
          }
        } else {
          appendRow(n + 1, title, r.id);
        }
      }
    } else if (strikeoutLike.has(resultType)) {
      if (n === 0) {
        appendRow(1, title, r.id);
      } else {
        const last = pitchEventsSorted[n - 1];
        const d = String(last.eventDetail || '').toLowerCase();
        if (d === 'foul' || d === 'ball') {
          appendRow(n + 1, title, r.id);
        } else {
          replaceLastRow(title, r.id);
        }
      }
    } else if (hitLike.has(resultType) || inPlayOutLike.has(resultType) || resultType === 'error') {
      if (n === 0) {
        appendRow(1, title, r.id);
      } else {
        const last = pitchEventsSorted[n - 1];
        const d = String(last.eventDetail || '').toLowerCase();
        if (d === 'in_play' || d === 'swinging_strike' || d === 'strike' || d === 'called_strike') {
          replaceLastRow(title, r.id);
        } else {
          appendRow(n + 1, title, r.id);
        }
      }
    } else {
      appendRow(Math.max(1, n + 1), title, r.id);
    }

    return { rows, finalCount: `${balls}-${strikes}` };
  };

  const gameEra = (er: number, ipStr: string) => {
    const ip = parseFloat(String(ipStr).replace(',', '.')) || 0;
    if (ip <= 0) return '—';
    return ((er / ip) * 9).toFixed(2);
  };
  const gameWhip = (h: number, bb: number, ipStr: string) => {
    const ip = parseFloat(String(ipStr).replace(',', '.')) || 0;
    if (ip <= 0) return '—';
    return ((h + bb) / ip).toFixed(2);
  };
  const gameOba = (hits: number, bf: number, bb: number, ibb: number, hb: number) => {
    const denom = bf - bb - ibb - hb;
    if (denom <= 0) return '—';
    return (hits / denom).toFixed(3).replace(/^0/, '');
  };

  const strikePct = (balls: number | null | undefined, strikes: number | null | undefined) => {
    const b = balls ?? 0;
    const s = strikes ?? 0;
    const total = b + s;
    if (total <= 0) return '—';
    return `${Math.round((s / total) * 100)}%`;
  };

  const renderPitchingTable = (teamName: string, pitchers: PitchingBoxScore[]) => {
    if (pitchers.length === 0) return null;
    const pitchHeaders = ['Dec','IP','H','R','ER','BB','SO','Kc','Ks','HR','HBP','WP','BF','NP','B','S','%S','GSc','ERA','WHIP','OBA'] as const;
    const groupBorder = (h: string) =>
      ['IP','Kc','HR','BF','ERA'].includes(h) ? 'border-l border-border-light' : '';
    const thWidth = (h: string) =>
      h === '%S' ? 'w-11' : h === 'ERA' || h === 'WHIP' || h === 'OBA' ? 'min-w-[2.75rem]' : h === 'BF' || h === 'NP' || h === 'B' || h === 'S' ? 'min-w-[2.25rem]' : 'min-w-[2rem]';

    const sumIp = (arr: PitchingBoxScore[]) => {
      let thirds = 0;
      for (const p of arr) {
        const s = String(p.inningsPitched || '0');
        const parts = s.split('.');
        thirds += parseInt(parts[0] || '0') * 3 + parseInt(parts[1] || '0');
      }
      const full = Math.floor(thirds / 3);
      const rem = thirds % 3;
      return { display: rem > 0 ? `${full}.${rem}` : `${full}`, ip: thirds / 3 };
    };

    const pitchCell = (p: PitchingBoxScore, h: string) => {
      const dec = p.decision === 'W' ? 'W' : p.decision === 'L' ? 'L' : p.decision === 'S' ? 'S' : '';
      const era = gameEra(p.earnedRuns ?? 0, p.inningsPitched);
      const whip = gameWhip(p.hits ?? 0, p.walks ?? 0, p.inningsPitched);
      switch (h) {
        case 'Dec':
          return (
            <td
              key={h}
              className={`text-center font-semibold py-1.5 ${dec === 'W' ? 'text-emerald-700' : dec === 'L' ? 'text-rose-700' : dec === 'S' ? 'text-text' : 'text-text-faint'}`}
            >
              {dec || '—'}
            </td>
          );
        case 'IP':
          return (
            <td key={h} className={`text-center text-text-muted py-1.5 ${groupBorder(h)}`}>
              {p.inningsPitched}
            </td>
          );
        case 'H': return <td key={h} className="text-center text-text-muted py-1.5">{p.hits}</td>;
        case 'R': return <td key={h} className="text-center text-text-muted py-1.5">{p.runs}</td>;
        case 'ER': return <td key={h} className="text-center text-text-muted py-1.5">{p.earnedRuns}</td>;
        case 'BB': return <td key={h} className="text-center text-text-muted py-1.5">{p.walks}</td>;
        case 'SO': return <td key={h} className="text-center text-text-muted py-1.5">{p.strikeouts}</td>;
        case 'Kc':
          return (
            <td key={h} className={`text-center text-text-faint py-1.5 ${groupBorder(h)}`}>
              {p.strikeoutsLooking ?? '—'}
            </td>
          );
        case 'Ks': return <td key={h} className="text-center text-text-faint py-1.5">{p.strikeoutsSwinging ?? '—'}</td>;
        case 'HR':
          return (
            <td key={h} className={`text-center text-text-muted py-1.5 ${groupBorder(h)}`}>
              {p.homeRuns}
            </td>
          );
        case 'HBP': return <td key={h} className="text-center text-text-muted py-1.5">{p.hitBatters ?? '—'}</td>;
        case 'WP': return <td key={h} className="text-center text-text-muted py-1.5">{p.wildPitches ?? '—'}</td>;
        case 'BF':
          return (
            <td key={h} className={`text-center text-text-faint py-1.5 ${groupBorder(h)}`}>
              {p.battersFaced ?? '—'}
            </td>
          );
        case 'NP': return <td key={h} className="text-center text-text-faint py-1.5">{p.pitchesThrown ?? '—'}</td>;
        case 'B': return <td key={h} className="text-center text-text-faint py-1.5">{p.balls ?? '—'}</td>;
        case 'S': return <td key={h} className="text-center text-text-faint py-1.5">{p.strikes ?? '—'}</td>;
        case '%S': return <td key={h} className="text-center text-text-faint py-1.5">{strikePct(p.balls, p.strikes)}</td>;
        case 'GSc': return <td key={h} className="text-center text-text-faint py-1.5">{p.gameScore ?? '—'}</td>;
        case 'ERA':
          return (
            <td key={h} className={`text-center text-text text-[10px] py-1.5 ${groupBorder(h)}`}>
              {era}
            </td>
          );
        case 'WHIP': return <td key={h} className="text-center text-text text-[10px] py-1.5">{whip}</td>;
        case 'OBA':
          return (
            <td key={h} className="text-center text-text text-[10px] py-1.5">
              {gameOba(p.hits ?? 0, p.battersFaced ?? 0, p.walks ?? 0, p.intentionalWalks ?? 0, p.hitBatters ?? 0)}
            </td>
          );
        default: return null;
      }
    };

    const ipResult = sumIp(pitchers);
    const tH = pitchers.reduce((s, p) => s + (p.hits ?? 0), 0);
    const tR = pitchers.reduce((s, p) => s + (p.runs ?? 0), 0);
    const tER = pitchers.reduce((s, p) => s + (p.earnedRuns ?? 0), 0);
    const tBB = pitchers.reduce((s, p) => s + (p.walks ?? 0), 0);
    const tK = pitchers.reduce((s, p) => s + (p.strikeouts ?? 0), 0);
    const tKc = pitchers.reduce((s, p) => s + (p.strikeoutsLooking ?? 0), 0);
    const tKs = pitchers.reduce((s, p) => s + (p.strikeoutsSwinging ?? 0), 0);
    const tHR = pitchers.reduce((s, p) => s + (p.homeRuns ?? 0), 0);
    const tHBP = pitchers.reduce((s, p) => s + (p.hitBatters ?? 0), 0);
    const tWP = pitchers.reduce((s, p) => s + (p.wildPitches ?? 0), 0);
    const tBF = pitchers.reduce((s, p) => s + (p.battersFaced ?? 0), 0);
    const tNP = pitchers.reduce((s, p) => s + (p.pitchesThrown ?? 0), 0);
    const tBalls = pitchers.reduce((s, p) => s + (p.balls ?? 0), 0);
    const tStrikes = pitchers.reduce((s, p) => s + (p.strikes ?? 0), 0);
    const tERA = ipResult.ip > 0 ? ((tER / ipResult.ip) * 9).toFixed(2) : '—';
    const tWHIP = ipResult.ip > 0 ? ((tH + tBB) / ipResult.ip).toFixed(2) : '—';
    const tIBB = pitchers.reduce((s, p) => s + (p.intentionalWalks ?? 0), 0);
    const tOBA = gameOba(tH, tBF, tBB, tIBB, tHBP);

    const totalCell = (h: string) => {
      switch (h) {
        case 'Dec': return <td key={h} className="py-1.5" />;
        case 'IP': return <td key={h} className={`text-center py-1.5 ${groupBorder(h)}`}>{ipResult.display}</td>;
        case 'H': return <td key={h} className="text-center py-1.5">{tH}</td>;
        case 'R': return <td key={h} className="text-center py-1.5">{tR}</td>;
        case 'ER': return <td key={h} className="text-center py-1.5">{tER}</td>;
        case 'BB': return <td key={h} className="text-center py-1.5">{tBB}</td>;
        case 'SO': return <td key={h} className="text-center py-1.5">{tK}</td>;
        case 'Kc': return <td key={h} className={`text-center py-1.5 ${groupBorder(h)}`}>{tKc}</td>;
        case 'Ks': return <td key={h} className="text-center py-1.5">{tKs}</td>;
        case 'HR': return <td key={h} className={`text-center py-1.5 ${groupBorder(h)}`}>{tHR}</td>;
        case 'HBP': return <td key={h} className="text-center py-1.5">{tHBP}</td>;
        case 'WP': return <td key={h} className="text-center py-1.5">{tWP}</td>;
        case 'BF': return <td key={h} className={`text-center py-1.5 ${groupBorder(h)}`}>{tBF}</td>;
        case 'NP': return <td key={h} className="text-center py-1.5">{tNP}</td>;
        case 'B': return <td key={h} className="text-center py-1.5">{tBalls}</td>;
        case 'S': return <td key={h} className="text-center py-1.5">{tStrikes}</td>;
        case '%S': return <td key={h} className="text-center py-1.5">{strikePct(tBalls, tStrikes)}</td>;
        case 'GSc': return <td key={h} className="py-1.5" />;
        case 'ERA': return <td key={h} className={`text-center text-[10px] py-1.5 ${groupBorder(h)}`}>{tERA}</td>;
        case 'WHIP': return <td key={h} className="text-center text-[10px] py-1.5">{tWHIP}</td>;
        case 'OBA': return <td key={h} className="text-center text-[10px] py-1.5">{tOBA}</td>;
        default: return null;
      }
    };

    return (
      <div className="mb-8">
        <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-text-muted">{teamName}</h4>
        <div className="overflow-x-auto overscroll-x-contain">
            <table className="min-w-[920px] w-full text-[11px] whitespace-nowrap font-mono tabular-nums">
              <thead>
                <tr className="border-b border-border text-text-faint">
                  <th className="sticky left-0 z-20 bg-surface text-left py-1.5 pl-2 pr-2 min-w-[7.5rem]">
                    {m.game.pitcher}
                  </th>
                  {pitchHeaders.map((h) => (
                    <th
                      key={h}
                      title={getStatAbbreviationMeaning(h, undefined, locale) ?? undefined}
                      className={`text-center py-2.5 px-1.5 text-[10px] font-semibold uppercase tracking-wide ${groupBorder(h)} ${thWidth(h)}`}
                    >
                      {h === 'SO' ? 'K' : h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pitchers.map((p) => {
                  return (
                    <tr key={p.playerId} className="border-b border-border-light">
                      <td className="sticky left-0 z-10 bg-surface py-1.5 pl-2 pr-2 font-sans font-medium text-text">
                        {p.firstName?.charAt(0)}. {p.lastName}
                      </td>
                      {pitchHeaders.map((h) => pitchCell(p, h))}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-border font-bold text-text">
                  <td className="sticky left-0 z-10 bg-surface py-1.5 pl-2 pr-2 text-left">
                    {m.game.totals}
                  </td>
                  {pitchHeaders.map((h) => totalCell(h))}
                </tr>
              </tfoot>
            </table>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen">
      {/* Header */}
      <div className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3">
          <Link href="/schedule" className="text-sm text-text-muted transition-colors hover:text-text">← {m.game.schedule}</Link>
          <div className="flex items-center gap-2">
            {status === 'live' && (
              <span className="text-xs font-semibold text-live">{m.game.live}</span>
            )}
            {status === 'final' && (
              <span className="text-xs text-text-muted">{m.game.final}</span>
            )}
            {viewerCount > 0 && (
              <span className="text-xs text-text-faint">
                {fill(m.game.watching, { n: viewerCount })}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-4 py-4">
        <div className="border border-border bg-surface">
        {/* Scoreboard */}
        <div className="px-4 py-4 sm:px-5">
            <div className="flex flex-col gap-3">
              {status === 'live' && (
                <div className="flex items-center gap-3 text-sm">
                  <span className="font-semibold text-text">
                    {inningLabel(displayHalf, displayInning)}
                  </span>
                  <svg viewBox="0 0 50 50" className="h-5 w-5" aria-hidden>
                    <rect x="19" y="2" width="12" height="12" transform="rotate(45 25 8)"
                      fill={displayBases.second ? '#111' : '#fff'} stroke="#666" strokeWidth="1.5" />
                    <rect x="35" y="18" width="12" height="12" transform="rotate(45 41 24)"
                      fill={displayBases.first ? '#111' : '#fff'} stroke="#666" strokeWidth="1.5" />
                    <rect x="3" y="18" width="12" height="12" transform="rotate(45 9 24)"
                      fill={displayBases.third ? '#111' : '#fff'} stroke="#666" strokeWidth="1.5" />
                  </svg>
                  <span className="text-text-muted">
                    {plural(locale, displayOuts, m.game.outOne, m.game.outMany)}
                  </span>
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-max min-w-full text-xs font-mono text-text-muted sm:text-sm">
                  <thead>
                    <tr className="text-text-faint">
                      <th className="sticky left-0 z-10 min-w-[9rem] bg-surface py-1.5 pr-3 text-left align-bottom" />
                      {Array.from({ length: maxInnings }, (_, i) => (
                        <th key={i} className="w-8 px-0 py-1.5 text-center font-medium tabular-nums sm:w-10">{i + 1}</th>
                      ))}
                      <th className="hidden w-8 border-l border-border py-1.5 text-center font-bold text-text sm:table-cell sm:w-9">R</th>
                      <th className="hidden w-8 py-1.5 text-center font-bold text-text sm:table-cell sm:w-9">H</th>
                      <th className="hidden w-8 py-1.5 text-center font-bold text-text sm:table-cell sm:w-9">E</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-t border-border-light">
                      <td className="sticky left-0 z-10 min-w-[9rem] bg-surface py-1.5 pr-3 text-left align-middle font-sans text-sm text-text">
                        <span className="flex min-w-0 items-baseline justify-between gap-3 sm:justify-start">
                          <span className="flex min-w-0 items-center gap-2 font-semibold">
                            <ScoreboardTeamLogo logoUrl={game.awayTeamLogoUrl} />
                            <span className="truncate">{game.awayTeamName}</span>
                          </span>
                          <span className="shrink-0 text-base font-bold tabular-nums sm:hidden">{displayScore.away}</span>
                        </span>
                        <div className="text-[11px] text-text-muted sm:hidden">{awayTeamHitsDisplay} H · {errorCounts.away} E</div>
                      </td>
                  {Array.from({ length: maxInnings }, (_, i) => {
                    const cell = i < awayLineScore.length ? awayLineScore[i] : null;
                    const isCurrent = status === 'live' && i + 1 === displayInning && displayHalf === 'top';
                    return (
                      <td key={i} className={`py-2 text-center tabular-nums ${isCurrent ? 'text-live font-bold' : cell != null ? 'text-text-muted' : 'text-text-faint'}`}>
                        {formatLineScoreCell(cell)}
                      </td>
                    );
                  })}
                  <td className="hidden border-l border-border py-2 text-center text-base font-bold tabular-nums text-text sm:table-cell">{displayScore.away}</td>
                  <td className="hidden py-2 text-center tabular-nums text-text-muted sm:table-cell">{awayTeamHitsDisplay}</td>
                  <td className="hidden py-2 text-center tabular-nums text-text-muted sm:table-cell">{errorCounts.away}</td>
                </tr>
                <tr className="border-t border-border-light">
                  <td className="sticky left-0 z-10 min-w-[9rem] bg-surface py-1.5 pr-3 text-left align-middle font-sans text-sm text-text">
                    <span className="flex min-w-0 items-baseline justify-between gap-3 sm:justify-start">
                      <span className="flex min-w-0 items-center gap-2 font-semibold">
                        <ScoreboardTeamLogo logoUrl={game.homeTeamLogoUrl} />
                        <span className="truncate">{game.homeTeamName}</span>
                      </span>
                      <span className="shrink-0 text-base font-bold tabular-nums sm:hidden">{displayScore.home}</span>
                    </span>
                    <div className="text-[11px] text-text-muted sm:hidden">{homeTeamHitsDisplay} H · {errorCounts.home} E</div>
                  </td>
                  {Array.from({ length: maxInnings }, (_, i) => {
                    const cell = i < homeLineScore.length ? homeLineScore[i] : null;
                    const isCurrent = status === 'live' && i + 1 === displayInning && displayHalf === 'bot';
                    return (
                      <td key={i} className={`py-2 text-center tabular-nums ${isCurrent ? 'text-live font-bold' : cell != null ? 'text-text-muted' : 'text-text-faint'}`}>
                        {formatLineScoreCell(cell)}
                      </td>
                    );
                  })}
                  <td className="border-l border-border py-2 text-center text-base font-bold tabular-nums text-text">{displayScore.home}</td>
                  <td className="py-2 text-center tabular-nums text-text-muted">{homeTeamHitsDisplay}</td>
                  <td className="py-2 text-center tabular-nums text-text-muted">{errorCounts.home}</td>
                </tr>
              </tbody>
            </table>
              </div>
            </div>
        </div>

        {/* Tab bar */}
        <div className="flex flex-wrap items-end justify-between gap-x-3 border-t border-border px-2">
          <div className="flex gap-1">
          {([
            { key: 'plays' as Tab, label: m.game.plays },
            { key: 'boxscore' as Tab, label: m.game.box },
            { key: 'pitching' as Tab, label: m.game.pitching },
          ]).map(t => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`px-4 py-2 text-sm border-b-2 ${
                tab === t.key
                  ? 'border-text font-semibold text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              {t.label}
            </button>
          ))}
          </div>
          {tab === 'plays' && (
            <div className="flex gap-3 pb-2 pr-2 text-xs">
              <button
                type="button"
                onClick={() => setPlayMode('compact')}
                className={playMode === 'compact' ? 'font-semibold text-text underline underline-offset-2' : 'text-text-muted hover:text-text'}
              >
                {m.game.summary}
              </button>
              <button
                type="button"
                onClick={() => setPlayMode('expanded')}
                className={playMode === 'expanded' ? 'font-semibold text-text underline underline-offset-2' : 'text-text-muted hover:text-text'}
              >
                {m.game.pitchByPitch}
              </button>
              <button
                type="button"
                aria-pressed={replayOn}
                onClick={() => {
                  if (replayOn) {
                    setReplayJump(null);
                    setReplayCursor(null);
                  }
                  setReplayFailed(false);
                  setReplayOn(!replayOn);
                }}
                className={replayOn ? 'font-semibold text-text underline underline-offset-2' : 'text-text-muted hover:text-text'}
              >
                {m.game.replay}
              </button>
            </div>
          )}
        </div>

        {/* Tab content */}
        <div className="p-4 sm:p-5">
          {/* PLAY-BY-PLAY */}
          {tab === 'plays' && (
            <div>
              {replayFailed && <p role="status" className="mb-4 text-sm text-text-muted">{m.replay.fieldUnavailable}</p>}
              {replayOn && !replayCode && <p role="status" className="mb-4 text-sm text-text-muted">{m.common.loading}</p>}
              {replayScript && GameReplayPanel && (
                <GameReplayPanel
                  plays={replayScript.plays}
                  jumpEventId={replayJump?.eventId ?? null}
                  jumpNonce={replayJump?.nonce ?? 0}
                  onActiveChange={onReplayCursor}
                  listRef={playListRef}
                />
              )}
              {groupedAtBats.length === 0 ? (
                <p className="text-sm text-text-muted">{m.game.noPlays}</p>
              ) : (
                <div
                  ref={playListRef}
                  data-replay-list=""
                  className={replayOn ? '-mx-4 max-h-[min(36rem,55vh)] overflow-y-auto overscroll-y-contain px-4 sm:-mx-5 sm:px-5' : undefined}
                >
                  {groupedAtBats.map(group => (
                    <div key={group.key}>
                      <div className="-mx-4 flex items-center gap-2 border-y border-border bg-surface-alt px-4 py-1.5 sm:-mx-5 sm:px-5">
                        <span className="shrink-0 text-sm font-semibold text-text">
                          {inningLabel(group.half, group.inning)}
                        </span>
                        <ScoreboardTeamLogo logoUrl={group.half === 'top' ? game.awayTeamLogoUrl : game.homeTeamLogoUrl} />
                        <span className="text-sm text-text-muted">
                          {group.half === 'top' ? game.awayTeamName : game.homeTeamName}
                        </span>
                      </div>

                      <div>
                        {(() => {
                          const absChronological = [...group.atBats].reverse();
                          const cumOuts: number[] = [];
                          let runningOuts = 0;
                          for (const ab of absChronological) {
                            runningOuts += (ab.result?.outsRecorded ?? 0);
                            for (const re of ab.betweenEvents) runningOuts += (re.outsRecorded ?? 0);
                            cumOuts.push(runningOuts);
                          }
                          cumOuts.reverse();

                          return group.atBats.map((ab, abIdx) => {
                            const result = ab.result;
                            const outsAfter = cumOuts[abIdx] ?? 0;
                            const formatted = result
                              ? formatPlayByPlay(result, {
                                  outsBefore: outsAfter - (result.outsRecorded ?? 0),
                                  outsAfter,
                                  ...fmtPbpCtx,
                                })
                              : null;
                            const stateEvt = result ?? ab.betweenEvents[ab.betweenEvents.length - 1] ?? ab.pitches[ab.pitches.length - 1] ?? null;
                            const runnerSummary = compactRunnerSummary(ab);
                            const pitchSymbols: ('B' | 'S' | 'F' | 'X' | 'P')[] = ab.pitches.map(pitchSymbol);
                            if (result) {
                              const walkLikeResult = ['walk', 'intentional_walk', 'hit_by_pitch', 'catcher_obstruction'].includes(result.eventType);
                              const nP = ab.pitches.length;
                              const lastPitch = nP > 0 ? ab.pitches[nP - 1] : null;
                              const lastDetail = String(lastPitch?.eventDetail || '').toLowerCase();
                              const allBalls = nP > 0 && ab.pitches.every(p => String(p.eventDetail || '').toLowerCase() === 'ball');
                              if (walkLikeResult) {
                                if (nP === 0) {
                                  pitchSymbols.push('B');
                                } else if (nP === 3 && allBalls) {
                                  pitchSymbols.push('B');
                                } else if (lastDetail === 'ball') {
                                  /* Walk merged into last ball row in detail; strip already ends with B */
                                } else {
                                  pitchSymbols.push('B');
                                }
                              } else {
                                if (nP === 0) {
                                  pitchSymbols.push('X');
                                } else if (lastDetail !== 'in_play') {
                                  pitchSymbols.push('X');
                                }
                              }
                            }
                            const pitchBreakdown = derivePitchBreakdown(ab);
                            const cardKey = `${group.key}-${abIdx}-${ab.result?.id ?? 'runner'}`;
                            const isSystemRow = result?.eventType === 'substitution' || result?.eventType === 'adjust_score' || result?.eventType === 'place_runner_second';
                            const scoring = (result?.runsScored ?? 0) > 0;
                            const title = formatted
                              ? formatted.title
                              : ab.pitches.length > 0
                                ? fill(m.game.atBat, { name: ab.batterName })
                                : stateEvt
                                  ? formatPlayByPlay(stateEvt, fmtPbpCtx).title
                                  : fill(m.game.play, { name: ab.batterName });
                            const anchorId = result?.id ?? ab.betweenEvents[0]?.id ?? ab.pitches[0]?.id ?? null;
                            const replayPlayId = anchorId != null ? replayScript?.playIdByEventId.get(anchorId) : undefined;
                            const replayStartId = replayPlayId == null ? null : replayStarts.get(replayPlayId) ?? anchorId;
                            const isCurrentPlay = Boolean(replayOn && replayPlayId && replayCursor?.playId === replayPlayId);

                            return (
                              <div
                                key={`ab-${abIdx}`}
                                data-replay-play={replayPlayId ?? undefined}
                                data-replay-event={replayStartId ?? undefined}
                                onClick={replayOn && replayStartId != null ? () => jumpToReplay(replayStartId) : undefined}
                                className={`border-b border-border-light py-2 ${replayOn && replayStartId != null ? 'cursor-pointer hover:bg-surface-alt' : ''} ${isCurrentPlay ? 'border-l-2 border-l-text bg-surface-alt pl-2' : ''}`}
                              >
                                <div className="flex items-baseline justify-between gap-4">
                                  <div className={`min-w-0 text-sm leading-snug ${scoring ? 'font-semibold text-text' : isSystemRow ? 'italic text-text-muted' : 'text-text'}`}>
                                    {replayOn && replayStartId != null ? (
                                      <button type="button" className="text-left hover:underline" aria-current={isCurrentPlay || undefined}
                                        onClick={(event) => { event.stopPropagation(); jumpToReplay(replayStartId); }}>
                                        {title}
                                      </button>
                                    ) : title}
                                  </div>
                                  {!isSystemRow && (
                                    <div className="flex shrink-0 flex-col items-end gap-1 text-xs tabular-nums text-text-faint">
                                      <span aria-hidden="true" className="flex gap-1">
                                        {[1, 2, 3].map(n => (
                                          <span key={n} className={`size-2 rounded-full ${outsAfter >= n ? 'bg-rose-600' : 'border border-slate-300 bg-white'}`} />
                                        ))}
                                      </span>
                                      {plural(locale, outsAfter, m.game.outOne, m.game.outMany)}
                                    </div>
                                  )}
                                </div>
                                {playMode === 'expanded' && pitchSymbols.length > 1 && (
                                  <div className="mt-1">
                                    <PitchLetterStrip symbols={pitchSymbols} />
                                  </div>
                                )}
                                {pitchBreakdown.rows.length > 1 && playMode === 'expanded' && (
                                  <div className="mt-1.5 space-y-1">
                                    {pitchBreakdown.rows.map((row, ri) => {
                                      const rowCurrent = Boolean(replayOn && row.eventId != null && replayCursor?.eventId === row.eventId);
                                      return (
                                      <div
                                        key={`${cardKey}-pitch-${ri}`}
                                        data-replay-event={row.eventId ?? undefined}
                                        className={`text-xs ${rowCurrent ? 'font-medium text-text' : 'text-text-muted'}`}
                                      >
                                        {replayOn && row.eventId != null ? (
                                          <button type="button" className="text-left hover:underline" aria-current={rowCurrent || undefined}
                                            onClick={(event) => { event.stopPropagation(); jumpToReplay(row.eventId); }}>
                                            <span className="tabular-nums text-text-faint">{row.pitchNo}.</span> {row.label}
                                          </button>
                                        ) : <><span className="tabular-nums text-text-faint">{row.pitchNo}.</span> {row.label}</>}
                                        {row.runnerNotes.map((note, ni) => {
                                          const noteCurrent = Boolean(replayOn && replayCursor?.eventId === note.eventId);
                                          return (
                                          <div
                                            key={`${cardKey}-pitch-${ri}-runner-${ni}`}
                                            data-replay-event={note.eventId}
                                            className={`ml-4 ${noteCurrent ? 'font-medium text-text' : 'text-text-faint'}`}
                                          >
                                            {replayOn ? (
                                              <button type="button" className="text-left hover:underline" aria-current={noteCurrent || undefined}
                                                onClick={(event) => { event.stopPropagation(); jumpToReplay(note.eventId); }}>
                                                {note.text}
                                              </button>
                                            ) : note.text}
                                          </div>
                                          );
                                        })}
                                      </div>
                                      );
                                    })}
                                  </div>
                                )}
                                {playMode === 'compact' && runnerSummary && (
                                  <div className="mt-0.5 text-xs text-text-muted">{runnerSummary.replace(/^[^:]+: /, '')}</div>
                                )}
                                {playMode === 'expanded' && ab.betweenEvents.length > 0 && pitchBreakdown.rows.length === 0 && (
                                  <div className="mt-1 space-y-0.5">
                                    {ab.betweenEvents.map((re, rei) => {
                                      const reFormatted = formatPlayByPlay(re, fmtPbpCtx);
                                      const noteCurrent = Boolean(replayOn && replayCursor?.eventId === re.id);
                                      return (
                                        <div
                                          key={`re-${rei}`}
                                          data-replay-event={re.id}
                                          className={`text-xs ${noteCurrent ? 'font-medium text-text' : 'text-text-muted'}`}
                                        >
                                          {replayOn ? (
                                            <button type="button" className="text-left hover:underline" aria-current={noteCurrent || undefined}
                                              onClick={(event) => { event.stopPropagation(); jumpToReplay(re.id); }}>
                                              {reFormatted.title}
                                            </button>
                                          ) : reFormatted.title}
                                          {re.runsScored > 0 && <span> ({plural(locale, re.runsScored, m.game.runOne, m.game.runMany)})</span>}
                                          {re.outsRecorded > 0 && <span> ({plural(locale, re.outsRecorded, m.game.outOne, m.game.outMany)})</span>}
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          });
                        })()}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* BOX SCORE */}
          {tab === 'boxscore' && (
            <div>
              {renderBattingTable(game.awayTeamName, awayLineup, awayBatting)}
              {renderBattingTable(game.homeTeamName, homeLineup, homeBatting)}
            </div>
          )}

          {/* PITCHING */}
          {tab === 'pitching' && (
            <div>
              {renderPitchingTable(game.awayTeamName, awayPitching)}
              {renderPitchingTable(game.homeTeamName, homePitching)}
              {awayPitching.length === 0 && homePitching.length === 0 && (
                <p className="text-sm text-text-muted">{pendingPitching ? m.common.loading : m.game.noPitching}</p>
              )}
            </div>
          )}
        </div>
        </div>

        {/* Game info footer */}
        <div className="mt-4 space-y-0.5 pb-8 text-center text-xs text-text-faint">
          {game.venue && <p>{game.venue}</p>}
          {game.umpire && <p>{fill(m.game.umpire, { name: game.umpire })}</p>}
          {game.officialScorer && <p>{fill(m.game.scorer, { name: game.officialScorer })}</p>}
          <p>{formatGameDateLong(game.scheduledAt)}</p>
        </div>
      </div>
    </div>
  );
}
