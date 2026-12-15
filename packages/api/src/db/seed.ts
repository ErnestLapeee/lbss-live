import { randomBytes } from 'node:crypto';
import { db } from './index.js';
import { users } from './schema/index.js';
import { hash } from 'argon2';
import { validatePasswordStrength } from '../lib/password-policy.js';

async function main() {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to seed: NODE_ENV is production.');
    process.exit(1);
  }
  try {
    // Create admin user (password must meet API policy: 12+ chars, upper, lower, number, symbol)
    const seedPassword =
      process.env.SEED_ADMIN_PASSWORD?.trim() || `Aa1!${randomBytes(18).toString('hex')}`;
    const pwCheck = validatePasswordStrength(seedPassword);
    if (!pwCheck.ok) {
      throw new Error(`SEED_ADMIN_PASSWORD invalid: ${pwCheck.message}`);
    }
    const passwordHash = await hash(seedPassword);
    const [created] = await db.insert(users).values({
      email: 'admin@lbss.lv',
      passwordHash,
      displayName: 'LBSS Admin',
      role: 'admin',
    }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
    if (!created) {
      console.log('Development administrator already exists. All records are unchanged.');
      return;
    }
    console.log('Development administrator created.');
    if (!process.env.SEED_ADMIN_PASSWORD?.trim()) {
      console.log(`Generated local development password: ${seedPassword}`);
    }
  } catch (err) {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  } finally {
    await db.$client.end({ timeout: 5 });
  }
}

main();
