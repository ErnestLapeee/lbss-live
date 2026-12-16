import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import {
  seasons,
  leagues,
  teams,
  leagueTeams,
  players,
  playerSeasons,
  games,
  gameEvents,
  gameLineups,
  playerGameBatting,
  playerGamePitching,
  playerGameFielding,
  playerSeasonBatting,
  playerSeasonPitching,
  playerSeasonFielding,
  standings,
  licenses,
  payments,
  articles,
  articleComments, articleLikes, siteTraffic, audienceDaily,
  users,
  playoffs,
  playoffSeries,
  teamLogos,
  playerAccolades,
  statRecomputeBackups,
  statRecomputeAudits,
  gameStatEdits,
  scoringClientOps,
} from '../db/schema/index.js';

/** Payload shape from GET /admin/backup/export (version 2+). */
export interface BackupPayload {
  exportedAt?: string;
  version: number;
  data: {
    seasons: Record<string, unknown>[];
    leagues: Record<string, unknown>[];
    teams: Record<string, unknown>[];
    leagueTeams: Record<string, unknown>[];
    players: Record<string, unknown>[];
    playerSeasons: Record<string, unknown>[];
    games: Record<string, unknown>[];
    gameEvents: Record<string, unknown>[];
    gameLineups: Record<string, unknown>[];
    playerGameBatting: Record<string, unknown>[];
    playerGamePitching: Record<string, unknown>[];
    playerGameFielding: Record<string, unknown>[];
    playerSeasonBatting: Record<string, unknown>[];
    playerSeasonPitching: Record<string, unknown>[];
    playerSeasonFielding: Record<string, unknown>[];
    standings: Record<string, unknown>[];
    licenses: Record<string, unknown>[];
    payments: Record<string, unknown>[];
    articleComments?: Record<string, unknown>[];
    articleLikes?: Record<string, unknown>[];
    audienceDaily?: Record<string, unknown>[];
    siteTraffic?: Record<string, unknown>[];
    articles: Record<string, unknown>[];
    users: Record<string, unknown>[];
    playoffs: Record<string, unknown>[];
    playoffSeries: Record<string, unknown>[];
    teamLogos?: Record<string, unknown>[];
    playerAccolades?: Record<string, unknown>[];
    statRecomputeBackups?: Record<string, unknown>[];
    statRecomputeAudits?: Record<string, unknown>[];
    gameStatEdits?: Record<string, unknown>[];
    scoringClientOps?: Record<string, unknown>[];
  };
}

const TRUNCATE_SQL = `
TRUNCATE TABLE
  game_stat_edits,
  stat_recompute_audits,
  stat_recompute_backups,
  scoring_client_ops,
  game_events,
  game_lineups,
  player_game_batting,
  player_game_pitching,
  player_game_fielding,
  games,
  player_season_batting,
  player_season_pitching,
  player_season_fielding,
  standings,
  payments,
  licenses,
  player_accolades,
  player_seasons,
  league_teams,
  leagues,
  article_comments,
  article_likes,
  site_traffic,
  audience_daily,
  audience_events,
  articles,
  sessions,
  users,
  players,
  playoff_series,
  playoffs,
  seasons,
  team_logos,
  teams
RESTART IDENTITY
`;

const SERIAL_TABLES = [
  'seasons',
  'teams',
  'playoffs',
  'playoff_series',
  'leagues',
  'league_teams',
  'players',
  'users',
  'articles',
  'article_comments',
  'player_seasons',
  'player_accolades',
  'licenses',
  'payments',
  'standings',
  'games',
  'game_lineups',
  'game_events',
  'player_game_batting',
  'player_game_pitching',
  'player_game_fielding',
  'player_season_batting',
  'player_season_pitching',
  'player_season_fielding',
  'stat_recompute_backups',
  'stat_recompute_audits',
  'game_stat_edits',
] as const;

async function syncSequences(tx: BackupTx) {
  for (const table of SERIAL_TABLES) {
    await tx.execute(sql.raw(`
      SELECT setval(
        pg_get_serial_sequence('${table}', 'id'),
        GREATEST((SELECT COALESCE(MAX(id), 1) FROM "${table}"), 1),
        (SELECT COUNT(*) > 0 FROM "${table}")
      )
    `));
  }
}

function arr<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

/** Calendar dates. A full timestamp here can shift the day when Postgres stores it. */
const DATE_ONLY_KEYS = new Set(['startDate', 'endDate', 'dateOfBirth']);

/**
 * Timestamps. The export writes these as ISO strings. Drizzle's timestamp columns
 * call `.toISOString()` on insert, so a string crashes the restore.
 */
const TIMESTAMP_KEYS = new Set([
  'createdAt',
  'updatedAt',
  'scheduledAt',
  'finalizedAt',
  'publishedAt',
  'issuedAt',
  'expiresAt',
  'confirmedAt',
  'lastComputedAt',
  'releasedAt',
]);

const DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})(?:[T\s]|$)/;

export function reviveBackupRow(row: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (typeof value !== 'string') {
      next[key] = value;
      continue;
    }
    if (DATE_ONLY_KEYS.has(key)) {
      const match = DATE_PREFIX.exec(value);
      next[key] = match ? match[1] : value;
      continue;
    }
    if (TIMESTAMP_KEYS.has(key)) {
      const parsed = new Date(value);
      next[key] = Number.isNaN(parsed.getTime()) ? value : parsed;
      continue;
    }
    next[key] = value;
  }
  return next;
}

function rowsForInsert(rows: unknown): Record<string, unknown>[] {
  return arr<Record<string, unknown>>(rows).map(reviveBackupRow);
}

/** A playoff season can point at its regular season, so the parent row has to be inserted first. */
export function orderSeasonRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const byId = new Map<number, Record<string, unknown>>();
  for (const row of rows) {
    const id = Number(row.id);
    if (!Number.isSafeInteger(id) || id <= 0 || byId.has(id)) throw new InvalidBackup('Invalid or duplicate season ID.');
    byId.set(id, row);
  }
  const ordered: Record<string, unknown>[] = [];
  const seen = new Set<number>();
  for (const start of byId.keys()) {
    const pending = new Set<number>();
    let id = start;
    while (!seen.has(id)) {
      if (pending.has(id)) throw new InvalidBackup('Circular season references.');
      const row = byId.get(id);
      if (!row) throw new InvalidBackup('Missing parent season.');
      pending.add(id);
      if (row.parentSeasonId == null || row.parentSeasonId === '') break;
      id = Number(row.parentSeasonId);
    }
    for (const next of Array.from(pending).reverse()) {
      seen.add(next);
      ordered.push(byId.get(next)!);
    }
  }
  return ordered;
}

export class InvalidBackup extends Error {}

const statValue = z.union([z.string().max(64), z.number().finite(), z.boolean(), z.null()]);
const statChanges = z.array(z.object({
  kind: z.enum(['batting', 'pitching', 'fielding']),
  teamId: z.number().int().positive(),
  playerId: z.number().int().positive(),
  field: z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/),
  before: statValue, after: statValue,
})).min(1).max(10_000);

export function validateBackupTables(payload: BackupPayload) {
  if (![2, 3, 4, 5, 6].includes(payload.version) || !payload.data || typeof payload.data !== 'object') {
    throw new InvalidBackup('Expected an LBSS version 2, 3, 4, 5 or 6 backup.');
  }
  const required = [
    'seasons', 'leagues', 'teams', 'leagueTeams', 'players', 'playerSeasons', 'games',
    'gameEvents', 'gameLineups', 'playerGameBatting', 'playerGamePitching', 'playerGameFielding',
    'playerSeasonBatting', 'playerSeasonPitching', 'playerSeasonFielding', 'standings',
    'licenses', 'payments', 'articles', 'users', 'playoffs', 'playoffSeries',
  ] as const;
  const optional = ['teamLogos', 'playerAccolades', 'statRecomputeBackups', 'statRecomputeAudits', 'gameStatEdits', 'scoringClientOps'] as const;
  const audience = ['audienceDaily'] as const;
  const media = ['articleComments', 'articleLikes', 'siteTraffic'] as const;
  for (const key of [...required, ...optional.filter(key => payload.version >= 4 || key in payload.data),
    ...audience.filter(key => payload.version >= 6 || key in payload.data),
    ...media.filter(key => payload.version >= 5 || key in payload.data)]) {
    const rows = payload.data[key];
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new InvalidBackup('Missing or invalid backup table ' + key + '.');
    }
  }
  for (const op of payload.data.scoringClientOps ?? []) {
    if (!Number.isInteger(op.gameId) || typeof op.clientOpId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(op.clientOpId)) {
      throw new InvalidBackup('Invalid scoring operation in backup.');
    }
  }
  for (const edit of payload.data.gameStatEdits ?? []) {
    if (!statChanges.safeParse(edit.changes).success || (edit.releasedAt == null) !== (edit.releasedBy == null)) {
      throw new InvalidBackup('Invalid official stat edit in backup.');
    }
  }
}

type LocalAccount = Pick<typeof users.$inferSelect, 'id' | 'email' | 'role' | 'isActive' | 'passwordHash'>;

// Never grant access based on a password, role change or stale activation in a file.
export function restoredAccounts(
  rows: Record<string, unknown>[], current: LocalAccount[], adminId: number, disabledHash: string,
) {
  const local = new Map(current.map(account => [account.id, account]));
  const result = rows.map(row => {
    const account = local.get(Number(row.id));
    const matches = account && account.id === row.id && account.email === row.email
      && account.role === row.role && account.isActive === true && row.isActive === true;
    return {
      ...row,
      id: row.id, role: row.role,
      isActive: Boolean(matches),
      passwordHash: matches ? account.passwordHash : disabledHash,
    };
  });
  if (!result.some(row => row.id === adminId && row.role === 'admin' && row.isActive)) {
    throw new InvalidBackup('The backup must include your active administrator account with the same ID and email.');
  }
  return result;
}

type BackupTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function insertRows(
  tx: BackupTx,
  table: Parameters<BackupTx['insert']>[0],
  rows: Record<string, unknown>[],
  chunk = 250,
) {
  if (rows.length === 0) return;
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    await tx.insert(table).values(slice as never);
  }
}

/**
 * Wipes all application data (same tables as backup export) and inserts rows from a backup file.
 * Call inside a transaction. Caller must enforce admin auth and confirmation token.
 */
export async function restoreFullBackup(
  tx: BackupTx,
  payload: BackupPayload,
  options: { adminId: number; disabledHash: string },
): Promise<{ rowCounts: Record<string, number> }> {
  validateBackupTables(payload);
  const d = payload.data;
  const seasonRows = orderSeasonRows(rowsForInsert(d.seasons));
  const current = await tx.select({
    id: users.id, email: users.email, role: users.role, isActive: users.isActive,
    passwordHash: users.passwordHash,
  }).from(users).for('update');
  const userRows = restoredAccounts(rowsForInsert(d.users), current, options.adminId, options.disabledHash);
  await tx.execute(sql.raw(TRUNCATE_SQL));

  await insertRows(tx, seasons, seasonRows);
  await insertRows(tx, teams, rowsForInsert(d.teams));
  const logoRows = rowsForInsert(d.teamLogos)
    .map((row) => ({
      teamId: Number(row.teamId),
      contentType: String(row.contentType || 'image/png'),
      data: Buffer.from(String(row.dataBase64 || ''), 'base64'),
      updatedAt: row.updatedAt instanceof Date ? row.updatedAt : new Date(),
    }))
    .filter((row) => Number.isFinite(row.teamId) && row.data.length > 0);
  await insertRows(tx, teamLogos, logoRows);
  await insertRows(tx, playoffs, rowsForInsert(d.playoffs));
  await insertRows(tx, playoffSeries, rowsForInsert(d.playoffSeries));
  await insertRows(tx, leagues, rowsForInsert(d.leagues));
  await insertRows(tx, leagueTeams, rowsForInsert(d.leagueTeams));
  await insertRows(tx, players, rowsForInsert(d.players));
  await insertRows(tx, playerAccolades, rowsForInsert(d.playerAccolades));

  await insertRows(tx, users, userRows);
  await insertRows(tx, statRecomputeBackups, rowsForInsert(d.statRecomputeBackups));
  await insertRows(tx, statRecomputeAudits, rowsForInsert(d.statRecomputeAudits));

  await insertRows(tx, articles, rowsForInsert(d.articles));
  await insertRows(tx, articleComments, rowsForInsert(d.articleComments));
  await insertRows(tx, articleLikes, rowsForInsert(d.articleLikes));
  await insertRows(tx, siteTraffic, rowsForInsert(d.siteTraffic));
  await insertRows(tx, audienceDaily, rowsForInsert(d.audienceDaily));
  await insertRows(tx, playerSeasons, rowsForInsert(d.playerSeasons));
  await insertRows(tx, licenses, rowsForInsert(d.licenses));
  await insertRows(tx, payments, rowsForInsert(d.payments));
  await insertRows(tx, standings, rowsForInsert(d.standings));
  await insertRows(tx, games, rowsForInsert(d.games));
  await insertRows(tx, gameStatEdits, rowsForInsert(d.gameStatEdits));
  await insertRows(tx, scoringClientOps, rowsForInsert(d.scoringClientOps));
  await insertRows(tx, gameLineups, rowsForInsert(d.gameLineups));
  await insertRows(tx, gameEvents, rowsForInsert(d.gameEvents));
  await insertRows(tx, playerGameBatting, rowsForInsert(d.playerGameBatting));
  await insertRows(tx, playerGamePitching, rowsForInsert(d.playerGamePitching));
  await insertRows(tx, playerGameFielding, rowsForInsert(d.playerGameFielding));
  await insertRows(tx, playerSeasonBatting, rowsForInsert(d.playerSeasonBatting));
  await insertRows(tx, playerSeasonPitching, rowsForInsert(d.playerSeasonPitching));
  await insertRows(tx, playerSeasonFielding, rowsForInsert(d.playerSeasonFielding));

  await syncSequences(tx);

  return {
    rowCounts: {
      seasons: arr(d.seasons).length,
      teams: arr(d.teams).length,
      leagues: arr(d.leagues).length,
      players: arr(d.players).length,
      users: userRows.length,
      games: arr(d.games).length,
      gameEvents: arr(d.gameEvents).length,
    },
  };
}
