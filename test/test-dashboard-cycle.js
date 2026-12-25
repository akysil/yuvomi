/**
 * Tests: the cycle tile of the overview counts the own cycle
 * Purpose: GET /health/cycle/periods without `user_id` also answers the periods
 *          other members share with the household (`visibility: family`). The
 *          tile shows the own cycle only, so the slice (session/slices.ts) has
 *          to ask with the own id. Driven through the real route and database
 *          with a second member who shares a newer period.
 * Run: npm run test:health-cycle
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { register } from 'node:module';
// @ts-expect-error better-sqlite3-multiple-ciphers ships no type declarations (TS7016)
import Database from 'better-sqlite3-multiple-ciphers';
import { parseHtml, select } from './css-cascade.js';
import { markupOf } from './lit-markup.js';
import { createHealthApp } from './health-app.js';
import { apiStub, overviewSession, withStage } from './overview-harness/index.js';

register('./test-browser-loader.mjs', import.meta.url);

process.env.DB_PATH = ':memory:';

const { MIGRATIONS, get, _setTestDatabase } = await import('../server/db.js');
const { renderCycleWidget } = await import('../public/pages/dashboard/tiles/health.ts');
const { addLocalDays, todayKey } = await import('../public/shared/date.ts');

const moduleDatabase = get();
const database = new Database(':memory:');
database.pragma('foreign_keys = ON');
for (const migration of MIGRATIONS) {
  if (typeof migration.up === 'function') migration.up(database);
  else database.exec(migration.up);
  if (typeof migration.afterUp === 'function') migration.afterUp(database);
}
_setTestDatabase(database);
moduleDatabase.close();

/** @param {string} name */
const seedUser = (name) => Number(database.prepare(`
  INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'hash', 'member')
`).run(name, name).lastInsertRowid);
/** @param {number} userId @param {number} daysAgo @param {string} visibility */
const seedPeriod = (userId, daysAgo, visibility) => database.prepare(
  'INSERT INTO cycle_periods (user_id, start_date, visibility) VALUES (?, ?, ?)',
).run(userId, addLocalDays(todayKey(), -daysAgo), visibility);

const OWN = seedUser('own');
const OTHER = seedUser('other');
seedPeriod(OWN, 20, 'private');
seedPeriod(OTHER, 3, 'family');

const app = await createHealthApp({
  auth: (req, _res, next) => {
    req.authUserId = OWN;
    req.authRole = 'member';
    req.session = { userId: OWN, role: 'member' };
    next();
  },
});
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/api/v1`;
const request = globalThis.fetch;

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  database.close();
});

/** @param {string} path */
async function fromServer(path) {
  const response = await request(`${base}${path}`);
  assert.equal(response.status, 200, path);
  return response.json();
}

/**
 * Loads the cycle slice of a session for `user`: what it asked and the day the tile shows.
 * @param {{ id: number, display_name: string } | null} user
 */
async function cycleTile(user) {
  const { stub, asked } = apiStub({ get: fromServer });
  return withStage({ globals: { __apiStub: stub } }, async () => {
    const { ses } = await overviewSession({ steps: ['slices'], user });
    await ses.ensureCycleSlice();
    const tile = parseHtml(markupOf(renderCycleWidget(ses.data.cycle)));
    return { asked, day: select(tile, '.cycle-widget__ring-num')[0]?.textContent ?? null };
  });
}

test('the cycle tile shows the own cycle day when another member shares a newer period', async () => {
  const visible = await fromServer('/health/cycle/periods');
  assert.equal(visible.data[0].user_id, OTHER, 'reach: without user_id the newest period is the shared one');

  assert.equal((await cycleTile({ id: OWN, display_name: 'own' })).day, '21');
});

test('without a known own id the cycle tile asks for nothing', async () => {
  assert.deepEqual(await cycleTile(null), { asked: [], day: null });
});
