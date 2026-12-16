import { boolean, date, index, integer, pgTable, primaryKey, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

const dimensions = () => ({
  country: varchar('country', { length: 2 }).notNull(),
  source: varchar('source', { length: 32 }).notNull(),
  section: varchar('section', { length: 32 }).notNull(),
  target: integer('target').notNull(),
  detail: varchar('detail', { length: 32 }).notNull(),
});

// Target is a validated public record ID, or zero for a general section.
// Tab opens are separate from page views so exploring a box score cannot inflate visits.
export const audienceDaily = pgTable('audience_daily', {
  day: date('day').notNull(),
  ...dimensions(),
  visits: integer('visits').notNull().default(0),
  views: integer('views').notNull().default(0),
  opens: integer('opens').notNull().default(0),
}, t => [primaryKey({ columns: [t.day, t.country, t.source, t.section, t.target, t.detail] })]);

// Short-lived and deliberately excluded from backup exports.
export const audienceEvents = pgTable('audience_events', {
  event: uuid('event').primaryKey(),
  visit: uuid('visit').notNull(),
  at: timestamp('at_time', { withTimezone: true }).notNull().defaultNow(),
  ...dimensions(),
  device: varchar('device', { length: 12 }).notNull(),
  isPage: boolean('is_page').notNull(),
}, t => [
  index('audience_events_time_idx').on(t.at),
  index('audience_events_visit_idx').on(t.visit, t.at),
]);
