// Run with Node 24, Playwright and Chrome. --before uses an optional local snapshot.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const { chromium } = createRequire(import.meta.url)('playwright');
const before = process.argv.includes('--before');
const root = new URL(before ? '../.temp/render-before/' : '../', import.meta.url);
const { makeServer } = await import(new URL('server.mjs', root));
const { makeVariant } = await import(new URL(before ? 'variants.mjs' : 'legacy/variants.mjs', root));
const median = values => Number(values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2));
const directory = await mkdtemp(join(tmpdir(), 'knowflow-bench-'));
const now = new Date(2026, 11, 25, 12).getTime();
let server, db, browser, base;

async function post(path, payload) {
  const response = await fetch(base + '/api/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
  const body = await response.json();
  assert.ok(response.ok, path + ': ' + body.error);
  return body;
}

async function seed() {
  const item = await post('media/sample', {});
  const diagnosis = await post('practice', { learner: 'me', id: item.id, ...item.suggestedPages });
  const answer = (sessionId, answers) => post('attempts', { learner: 'me', sessionId, stage: 'first', answers });
  await answer(diagnosis.sessionId, [1]);
  const retest = await post('retests', { learner: 'me', sessionId: diagnosis.sessionId });
  const passed = await answer(retest.sessionId, makeVariant(0).map(q => q.answer));
  assert.equal(passed.attempts[0].outcome.score, 3);
  return db.prepare('SELECT snapshot, attempts FROM practice_sessions WHERE id = ?').get(retest.sessionId);
}

// Grow one database without timing fixture creation. Copies model read load only.
function grow(template, total) {
  const { count } = db.prepare('SELECT count(*) AS count FROM practice_sessions').get();
  const insert = db.prepare(`INSERT INTO practice_sessions(id,learner,snapshot,attempts,updated)
    VALUES (?, 'me', json_set(?, '$.parentId', ?), ?, ?)`);
  db.exec('BEGIN');
  try {
    for (let i = count; i < total; i++) {
      insert.run(randomUUID(), template.snapshot, randomUUID(), template.attempts, now + i);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return db.prepare('SELECT id FROM practice_sessions ORDER BY updated DESC, rowid DESC LIMIT 2').all().map(row => row.id);
}

async function measureHttp(expectedIds) {
  const samples = [];
  let body;
  for (let i = -2; i < 11; i++) {
    const start = performance.now();
    const response = await fetch(base + '/api/practice?learner=me&view=summary&limit=30');
    body = await response.arrayBuffer();
    const elapsed = performance.now() - start;
    assert.equal(response.status, 200);
    if (i >= 0) samples.push(elapsed);
  }
  const { sessions } = JSON.parse(Buffer.from(body));
  assert.deepEqual(sessions.slice(0, 2).map(s => s.sessionId), expectedIds);
  return { bytes: body.byteLength, readMs: median(samples), returned: sessions.length };
}

async function measureBrowser(ids) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 912 } });
  const details = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/practice/')) details.push(request);
  });
  try {
    await page.goto(base + '/classic');
    const ready = index => page.waitForFunction(({ index, id }) => {
      const row = document.querySelectorAll('#sessions button')[index];
      return row?.getAttribute('aria-current') === 'true' && !row.disabled &&
        document.querySelector('#exercise h3') && document.querySelector('#next-step')?.dataset.id === id;
    }, { index, id: ids[index] });
    await ready(0);
    details.length = 0;
    await page.locator('#sessions button').nth(1).evaluate(button => button.click());
    await ready(1);
    const cold = details.splice(0);
    const times = [];
    for (const request of cold) {
      const response = await request.response();
      assert.ok(response?.ok());
      await response.finished();
      times.push(request.timing().responseEnd);
    }
    const result = await page.evaluate(ids => {
      const list = document.getElementById('sessions');
      const rows = () => list.querySelectorAll('button');
      const original = [...rows()], samples = [];
      for (let i = -4; i < 11; i++) {
        const index = i & 1;
        const button = rows()[index];
        const start = performance.now();
        button.click();
        const elapsed = performance.now() - start;
        if (rows()[index].getAttribute('aria-current') !== 'true' ||
            !document.querySelector('#exercise h3') || document.querySelector('#next-step')?.dataset.id !== ids[index]) {
          throw new Error('Cached switch did not display expected session synchronously');
        }
        if (i >= 0) samples.push(elapsed);
      }
      return { samples, buttons: original.length, reused: original.filter(b => b.isConnected).length,
        elements: list.querySelectorAll('*').length };
    }, ids);
    const { samples, ...counts } = result;
    return { ...counts, switchMs: median(samples), coldRequests: cold.length,
      coldHttpMs: times.length ? median(times) : null, warmRequests: details.length };
  } finally { await page.close(); }
}

try {
  server = await makeServer({ directory, aiEnabled: false, now: () => now });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
  db = new DatabaseSync(join(directory, 'practice.sqlite'));
  const template = await seed();
  browser = await chromium.launch({ channel: 'chrome' });
  console.log(JSON.stringify({ before, node: process.version, chrome: browser.version() }));
  for (const total of [10, 100, 500, 1000]) {
    const ids = grow(template, total);
    const http = await measureHttp(ids);
    const ui = await measureBrowser(ids);
    assert.equal(ui.buttons, http.returned);
    console.log(JSON.stringify({ total, ...http, ...ui }));
  }
} finally {
  await browser?.close();
  db?.close();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}
