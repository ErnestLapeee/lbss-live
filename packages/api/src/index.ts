import { buildApp } from './app.js';
import { db } from './db/index.js';

const PORT = Number(process.env.PORT || process.env.API_PORT || '3002');
const HOST = '0.0.0.0';

async function start() {
  const app = await buildApp();
  await app.listen({ port: PORT, host: HOST });

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    const deadline = setTimeout(() => process.exit(1), 30_000);
    deadline.unref();
    try {
      await app.close();
    } catch (err) {
      app.log.error(err);
      process.exitCode = 1;
    } finally {
      await db.$client.end({ timeout: 5 });
    }
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

start().catch(async () => {
  console.error('API startup failed. Check the database connection, schema and listening port.');
  await db.$client.end({ timeout: 5 });
  process.exitCode = 1;
});
