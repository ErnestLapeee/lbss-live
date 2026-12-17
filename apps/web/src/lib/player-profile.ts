import { apiFetch } from './api';

type SeasonChoice = { id: number; name: string; year: number; seasonKind?: string; leagueLevel?: string };
type ProfileSections = {
  seasons: SeasonChoice[] | null;
  batting: Record<string, unknown>[] | null;
  positions: { position: number; games: number }[] | null;
};

type PublicPlayer = {
  id: number;
  firstName: string;
  lastName: string;
  profileViews: number;
  nationality: string | null;
  bats: string | null;
  throws: string | null;
  heightCm: number | null;
  weightKg: number | null;
  photoUrl: string | null;
  bio: string | null;
  accolades: { seasonYear: number; seasonName: string; teamName: string; honor: string; label?: string | null }[];
  profile?: ProfileSections;
};

async function legacyRows<T>(path: string): Promise<T[] | null> {
  const data = await apiFetch<T[]>(path).catch(() => null);
  return Array.isArray(data) ? data : null;
}

export async function fetchPlayerProfile(slug: string): Promise<PublicPlayer & { profile: ProfileSections }> {
  const base = '/api/public/players/' + encodeURIComponent(slug);
  const player = await apiFetch<PublicPlayer>(base + '?include=profile');
  if (player.profile) return { ...player, profile: player.profile };

  // During a rolling deploy the previous API ignores the include option.
  // Never retry a missing or inactive player through alternate endpoints.
  const [seasons, batting, positions] = await Promise.all([
    legacyRows<SeasonChoice>(base + '/seasons'),
    legacyRows<Record<string, unknown>>(base + '/stats'),
    legacyRows<{ position: number; games: number }>(base + '/fielding-by-position'),
  ]);
  return { ...player, profile: { seasons, batting, positions } };
}
