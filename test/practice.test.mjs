import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { makeServer } from '../server.mjs';

test('HTTP: offline PDF practice, saved answers, follow-up routing and source identity', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'knowflow-practice-'));
  let server, base;
  const stop = async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  };
  t.after(async () => {
    await stop();
    await rm(directory, { recursive: true, force: true });
  });
  async function boot() {
    server = await makeServer({ directory, aiEnabled: false });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  }
  async function request(path, options, expected = 200) {
    const response = await fetch(base + path, options);
    const data = await response.json();
    assert.equal(response.status, expected, `${path}: ${JSON.stringify(data)}`);
    return data;
  }
  const post = (path, data, status) => request(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  }, status);
  const history = async learner => (await request('/api/practice?learner=' + learner)).sessions;
  const answer = ({ learner, sessionId, stage }, answers, status) =>
    post('/api/attempts', { learner, sessionId, stage, answers }, status);

  await boot();
  const bundled = await post('/api/media/sample', {}, 201);
  assert.deepEqual(bundled.suggestedPages, { definition: 2, exchange: 3 });
  assert.equal((await post('/api/media/sample', {})).id, bundled.id);
  const sample = await fetch(base + '/selection-sort.pdf');
  assert.equal(sample.status, 200);
  const body = await sample.arrayBuffer();
  const upload = () => request('/api/media?name=sort.pdf', { method: 'POST', body }, 201);
  const pdf = await upload();
  assert.equal(pdf.pages, 3);
  assert.deepEqual(pdf.suggestedPages, { definition: 2, exchange: 3 });
  const start = (learner, pages = pdf.suggestedPages, status = 201) =>
    post('/api/practice', { learner, id: pdf.id, ...pages }, status);
  await start('me', { definition: 2, exchange: 4 }, 400);
  const first = await start('me');
  assert.equal(first.stage, 'first');
  assert.equal(first.questions.length, 1);
  assert.equal(first.questions[0].answer, undefined);
  await answer({ ...first, stage: 'followup' }, [0, 1], 409);
  await answer(first, [99], 400);
  await answer({ ...first, learner: 'peer' }, [0], 404);
  assert.deepEqual(await history('peer'), []);
  const pending = await answer(first, [0]);
  assert.equal(pending.stage, 'followup');
  assert.equal(pending.questions.length, 2);
  assert.equal(pending.attempts.length, 1);
  assert.deepEqual(pending.attempts[0].answers, [0]);
  assert.equal(pending.attempts[0].questions[0].explanation, undefined);
  assert.equal(pending.attempts[0].questions[0].prompt, first.questions[0].prompt);
  assert.ok(pending.attempts[0].submittedAt);
  await answer(first, [1], 409);
  await answer(pending, [0], 400);

  await stop();
  await boot();
  const restored = (await history('me')).find(s => s.sessionId === first.sessionId);
  assert.equal(restored.stage, 'followup');
  assert.deepEqual(restored.questions, pending.questions);
  assert.deepEqual(restored.attempts, pending.attempts);
  assert.deepEqual((await answer(first, [0])).attempts, pending.attempts);
  const done = await answer(restored, [0, 1]);
  assert.equal(done.stage, 'done');
  assert.equal(done.attempts.length, 2);
  assert.deepEqual(done.recommendation.pages, [2]);
  assert.ok(done.recommendation.reason);
  assert.deepEqual((await answer(restored, [0, 1])).attempts, done.attempts);
  const page = await fetch(`${base}/api/media/${done.source.id}/page?n=${done.recommendation.pages[0]}`);
  assert.equal(page.status, 200);
  assert.equal(Buffer.from(await page.arrayBuffer()).readUInt16BE(0), 0xffd8);

  const cases = [
    [[1, 0], [3]], [[1, 1], [3, 2]], [[0, 0], []], [[], []],
    [[2, 0], []], [[2, 1], []], [[2, 2], []], [[0, 2], []], [[1, 2], []]
  ];
  for (const [answers, pages] of cases) {
    const followup = await answer(await start('peer'), [0]);
    const result = await answer(followup, answers);
    assert.equal(result.stage, 'done');
    assert.deepEqual(result.recommendation.pages, pages, JSON.stringify(answers));
  }
  assert.equal((await answer(await start('peer'), [1])).stage, 'done');
  assert.equal((await history('peer')).length, cases.length + 1);
  assert.equal((await history('me')).length, 1);

  const paused = await answer(await start('peer'), [0]);
  await request('/api/media/' + pdf.id, { method: 'DELETE' });
  assert.notEqual((await upload()).id, pdf.id);
  await answer(paused, [0, 1], 410);
  const old = (await history('me')).find(s => s.sessionId === first.sessionId);
  assert.equal(old.available, false);
  assert.equal(old.source.id, pdf.id);
  assert.deepEqual(old.attempts, done.attempts);
  assert.equal((await fetch(page.url)).status, 404);
});
