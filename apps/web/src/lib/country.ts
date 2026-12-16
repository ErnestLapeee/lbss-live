import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { Reader } from 'mmdb-lib';

const file = 'node_modules/@ip-location-db/geo-whois-asn-country-mmdb/geo-whois-asn-country.mmdb';
async function openDatabase() {
  // Support both next start apps/web from the workspace and next start from apps/web.
  const bytes = await readFile(join(process.cwd(), file))
    .catch(() => readFile(join(process.cwd(), 'apps/web', file)));
  return new Reader(bytes);
}
let database: Promise<Awaited<ReturnType<typeof openDatabase>> | null> | undefined;

// Railway's reverse proxy supplies X-Real-IP. The client never supplies
// coordinates or a country. Do not treat Railway's edge region as a country.
export async function countryCode(address: string | null): Promise<string> {
  if (!address || !isIP(address)) return 'ZZ';
  try {
    database ??= openDatabase().catch(() => {
      console.warn('Country database unavailable. Using unknown country.');
      return null;
    });
    const row = (await database)?.get(address) as unknown as { country_code?: string } | null;
    const code = row?.country_code;
    return code && /^[A-Z]{2}$/.test(code) ? code : 'ZZ';
  } catch { return 'ZZ'; }
}
