import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { handleRequest, purgeExpired } from './worker.mjs';

const start = Date.parse('2026-12-04T12:00:00Z');
const origin = 'https://lpassig.github.io';
const worker = 'https://analytics.example';
const migration = readFileSync(new URL('./migrations/0001_counts.sql', import.meta.url), 'utf8');

function fixture(t) {
  const sql = new DatabaseSync(':memory:');
  sql.exec(migration);
  t.after(() => sql.close());
  const db = {
    prepare(statement) {
      return { bind(...args) {
        const query = sql.prepare(statement);
        return { run: () => query.run(...args), results: () => query.all(...args) };
      } };
    },
    batch(statements) {
      return statements.map(statement => ({ results: statement.results() }));
    },
  };
  const env = { DB: db, GAME_ORIGIN: origin, DASHBOARD_PASSWORD: 'example-owner-password', VISITOR_SECRET: 'example-hmac-key' };

  function record(event, { ip = '192.0.2.1', time = start, headers = {} } = {}) {
    return handleRequest(new Request(`${worker}/${event}`, {
      method: 'POST',
      headers: { Origin: origin, 'User-Agent': 'Test browser', 'CF-Connecting-IP': ip, ...headers },
    }), env, time);
  }
  function report(time) {
    return handleRequest(new Request(`${worker}/dashboard`, {
      headers: { Authorization: `Basic ${btoa(`owner:${env.DASHBOARD_PASSWORD}`)}` },
    }), env, time);
  }
  return { sql, env, record, report };
}

test('daily visitors deduplicate within the day and rotate the key the next day', async t => {
  const { sql, record, report } = fixture(t);
  assert.equal((await record('visit')).status, 204);
  await record('visit');
  await record('visit', { ip: '192.0.2.2' });
  const tomorrow = start + 86_400_000;
  await record('visit', { time: tomorrow });
  assert.deepEqual(sql.prepare('SELECT day, visitors FROM daily_totals ORDER BY day').all().map(row => Object.values(row)),
    [['2026-12-04', 2], ['2026-12-05', 1]]);
  const keys = sql.prepare('SELECT visitor FROM daily_visitors').all().map(row => row.visitor);
  assert.equal(new Set(keys).size, 3);
  assert(keys.every(value => /^[a-f0-9]{64}$/.test(value)));
  const summary = await (await report(tomorrow)).text();
  assert.match(summary, /Unique visitors today \(UTC\)<\/dt><dd>1<\/dd>/);
  assert(!keys.some(key => summary.includes(key)));
});

test('presence deduplicates renewals and expires without changing daily traffic', async t => {
  const { sql, env, record, report } = fixture(t);
  await record('visit');
  await record('playing');
  await record('playing', { time: start + 45_000 });
  await record('playing', { time: start + 10_000 });
  await record('playing', { time: start + 60_000, ip: '192.0.2.2' });
  assert.match(await (await report(start + 60_000)).text(), /Players active now<\/dt><dd>2<\/dd>/);
  assert.match(await (await report(start + 140_000)).text(), /Players active now<\/dt><dd>1<\/dd>/);
  assert.match(await (await report(start + 150_000)).text(), /Players active now<\/dt><dd>0<\/dd>/);
  await purgeExpired(env, start + 86_400_000);
  assert.equal(sql.prepare('SELECT COUNT(*) AS count FROM presence').get().count, 0);
  assert.equal(sql.prepare('SELECT COUNT(*) AS count FROM daily_visitors').get().count, 0);
  assert.equal(sql.prepare('SELECT visitors FROM daily_totals').get().visitors, 1);
});

test('public requests cannot read the dashboard and opt-outs write nothing', async t => {
  const { sql, env, record, report } = fixture(t);
  assert.equal((await record('visit', { headers: { Origin: 'https://other.example' } })).status, 403);
  assert.equal((await record('visit', { headers: { 'Sec-GPC': '1' } })).status, 204);
  assert.equal((await record('playing', { headers: { DNT: '1' } })).status, 204);
  assert.equal(sql.prepare('SELECT COUNT(*) AS count FROM daily_totals').get().count, 0);
  assert.equal(sql.prepare('SELECT COUNT(*) AS count FROM presence').get().count, 0);

  const unauthenticated = await handleRequest(new Request(`${worker}/dashboard`), env);
  assert.equal(unauthenticated.status, 401);
  assert.match(unauthenticated.headers.get('WWW-Authenticate'), /^Basic /);
  assert.equal(unauthenticated.headers.get('Cache-Control'), 'no-store');
  assert.doesNotMatch(await unauthenticated.text(), /Players active now/);
  const incorrect = new Request(`${worker}/dashboard`, { headers: { Authorization: `Basic ${btoa('owner:wrong')}` } });
  assert.equal((await handleRequest(incorrect, env)).status, 401);
  assert.equal((await report(start)).status, 200);
  const disabled = new Request(`${worker}/visit`, { method: 'POST', headers: { Origin: origin } });
  assert.equal((await handleRequest(disabled, { ...env, VISITOR_SECRET: '' })).status, 503);
});
