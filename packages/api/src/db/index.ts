import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema/index.js';

const connectionString = process.env.DATABASE_URL!;
const client = postgres(connectionString, { connect_timeout: 10, idle_timeout: 60 });
export const db = drizzle(client, { schema });
export type Database = typeof db;
