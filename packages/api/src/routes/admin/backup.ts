import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import { hash, argon2id } from 'argon2';
import { z } from 'zod';
import { lockDirectory } from '../../middleware/auth.js';
import { db } from '../../db/index.js';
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
} from '../../db/schema/index.js';
import { InvalidBackup, restoreFullBackup, type BackupPayload } from '../../services/backup-restore.js';

const BACKUP_VERSION = 6;

function jsonReplacer(_key: string, value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  return value;
}

/** Only full admins may export/import full-database JSON (contains private records). */
async function requireAdminForBackup(request: FastifyRequest, reply: FastifyReply) {
  if (request.user?.role !== 'admin') {
    return reply.status(403).send({
      message: 'Full database backup and restore require an admin account.',
    });
  }
}

const importBodySchema = z.object({
  confirm: z.literal('LBSS_REPLACE_ALL_DATA'),
  backup: z
    .record(z.unknown())
    .refine(
      (v) =>
        v != null &&
        typeof v.version === 'number' &&
        v.data != null &&
        typeof v.data === 'object' &&
        !Array.isArray(v.data),
      { message: 'backup must include numeric version and a data object' },
    ),
});

export async function adminBackupRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAdminForBackup);

  app.get('/export', async (request, reply) => {
    try {
      const [
        seasonsData,
        leaguesData,
        teamsData,
        leagueTeamsData,
        playersData,
        playerSeasonsData,
        gamesData,
        gameEventsData,
        gameLineupsData,
        playerGameBattingData,
        playerGamePitchingData,
        playerGameFieldingData,
        playerSeasonBattingData,
        playerSeasonPitchingData,
        playerSeasonFieldingData,
        standingsData,
        licensesData,
        paymentsData,
        articlesData,
        commentsData, likesData, trafficData, dailyData,
        usersData,
        playoffsData,
        playoffSeriesData,
        teamLogosData,
        playerAccoladesData,
        archivedBackups,
        archivedAudits,
        statEdits,
        scoringOps,
      ] = await db.transaction(async (tx) => Promise.all([
        tx.select().from(seasons),
        tx.select().from(leagues),
        tx.select().from(teams),
        tx.select().from(leagueTeams),
        tx.select().from(players),
        tx.select().from(playerSeasons),
        tx.select().from(games),
        tx.select().from(gameEvents),
        tx.select().from(gameLineups),
        tx.select().from(playerGameBatting),
        tx.select().from(playerGamePitching),
        tx.select().from(playerGameFielding),
        tx.select().from(playerSeasonBatting),
        tx.select().from(playerSeasonPitching),
        tx.select().from(playerSeasonFielding),
        tx.select().from(standings),
        tx.select().from(licenses),
        tx.select().from(payments),
        tx.select().from(articles),
        tx.select().from(articleComments), tx.select().from(articleLikes), tx.select().from(siteTraffic), tx.select().from(audienceDaily),
        tx.select({
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          role: users.role,
          playerId: users.playerId,
          isActive: users.isActive,
          createdAt: users.createdAt,
        }).from(users),
        tx.select().from(playoffs),
        tx.select().from(playoffSeries),
        tx.select().from(teamLogos),
        tx.select().from(playerAccolades),
        tx.select().from(statRecomputeBackups),
        tx.select().from(statRecomputeAudits),
        tx.select().from(gameStatEdits),
        tx.select().from(scoringClientOps),
      ]), { isolationLevel: 'repeatable read', accessMode: 'read only' });

      const backup = {
        exportedAt: new Date().toISOString(),
        version: BACKUP_VERSION,
        data: {
          seasons: seasonsData,
          leagues: leaguesData,
          teams: teamsData,
          leagueTeams: leagueTeamsData,
          players: playersData,
          playerSeasons: playerSeasonsData,
          games: gamesData,
          gameEvents: gameEventsData,
          gameLineups: gameLineupsData,
          playerGameBatting: playerGameBattingData,
          playerGamePitching: playerGamePitchingData,
          playerGameFielding: playerGameFieldingData,
          playerSeasonBatting: playerSeasonBattingData,
          playerSeasonPitching: playerSeasonPitchingData,
          playerSeasonFielding: playerSeasonFieldingData,
          standings: standingsData,
          licenses: licensesData,
          payments: paymentsData,
          articles: articlesData,
          articleComments: commentsData, articleLikes: likesData, siteTraffic: trafficData, audienceDaily: dailyData,
          users: usersData,
          statRecomputeBackups: archivedBackups,
          statRecomputeAudits: archivedAudits,
          gameStatEdits: statEdits,
          scoringClientOps: scoringOps,
          playoffs: playoffsData,
          playoffSeries: playoffSeriesData,
          playerAccolades: playerAccoladesData,
          teamLogos: teamLogosData.map((row) => ({
            teamId: row.teamId,
            contentType: row.contentType,
            dataBase64: Buffer.from(row.data).toString('base64'),
            updatedAt: row.updatedAt,
          })),
        },
      };

      const dateStr = new Date().toISOString().replace(/[:]/g, '-').replace(/\.\d{3}Z$/, 'Z');
      const body = JSON.stringify(backup, jsonReplacer);
      request.log.info(
        {
          event: 'backup_export',
          userId: request.user?.id,
          userEmail: request.user?.email,
          bytes: Buffer.byteLength(body, 'utf8'),
        },
        'Admin backup exported',
      );
      reply.header('Cache-Control', 'private, no-store');
      reply.header('Content-Type', 'application/json; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename=lbss-backup-${dateStr}.json`);
      return reply.send(Buffer.from(body, 'utf8'));
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to export backup' });
    }
  });

  app.post<{ Body: unknown }>('/import', { bodyLimit: 100 * 1024 * 1024 }, async (request, reply) => {
    try {
      const parsed = importBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          message: 'Invalid import body. Send JSON: { "confirm": "LBSS_REPLACE_ALL_DATA", "backup": { ... } }',
          details: parsed.error.flatten(),
        });
      }

      const { backup: rawBackup } = parsed.data;
      const payload = rawBackup as unknown as BackupPayload;

      const adminId = request.user!.id;
      const disabledHash = await hash(randomBytes(32), { type: argon2id });
      const result = await db.transaction(async (tx) => {
        if (!await lockDirectory(tx, request)) return null;
        return restoreFullBackup(tx, payload, { adminId, disabledHash });
      });
      if (!result) return reply.status(403).send({ message: 'Administrator access required' });

      return reply.send({
        ok: true,
        message: 'Database restored from backup. All sessions cleared; log in again.',
        rowCounts: result.rowCounts,
      });
    } catch (err) {
      if (err instanceof InvalidBackup) return reply.status(400).send({ message: err.message });
      // Driver errors can contain private row data and credentials.
      request.log.error({ userId: request.user?.id }, 'Backup import failed');
      return reply.status(500).send({ message: 'Import failed. No changes were saved.' });
    }
  });
}
