import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../server.mjs';

const midnight = new Date(2027, 0, 1).getTime();
const title = '首轮规则', key = [1, 2, 3];
const custom = review => review.skills.filter(s => s.custom);
const hidden = session => assert.doesNotMatch(JSON.stringify(session), /"answer"|"explanation"/);

function quiz(round) {
  const prompts = ['首轮要找出哪个元素？', '首轮结束时最小元素在哪？', '首轮需要比较几次？'];
  const choices = [
    ['最大值', '最小值', '首项', '末项'],
    ['末项', '中间', '首项', '倒数第二项'],
    ['零次', '一次', '四次', '三次']
  ];
  return { questions: prompts.map((prompt, i) => ({
    prompt: `对 [${round + 3}, 1, 3, 2] 进行简单选择排序。${prompt}`,
    options: choices[i], answer: key[i], explanation: '在四项中比较三次，找出最小值放到首位。'
  })) };
}

async function fixture(t, generate = quiz) {
  const directory = await mkdtemp(join(tmpdir(), 'kf-topics-'));
  const calls = [];
  const complete = generate && (async (system, content, validate) => {
    calls.push({ system, content });
    return validate(generate(calls.length));
  });
  let server, base, now = midnight - 1;
  async function stop() {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => {
    await stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  async function boot(time = now) {
    await stop();
    now = time;
    server = await makeServer({ directory, complete, now: () => now });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = 'http://127.0.0.1:' + server.address().port + '/api/';
  }
  async function api(path, data, expected = 200) {
    const response = await fetch(base + path, data && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    });
    const result = await response.json();
    assert.equal(response.status, expected, path + ' ' + (result.error ?? ''));
    return result;
  }
  await boot();
  const pdf = await api('media/sample', {}, 201);
  const topic = (params = { title }, expected = 201) =>
    api('topics', { learner: 'me', id: pdf.id, page: 1, ...params }, expected);
  const submit = ({ learner, sessionId, skill, stage }, answers, status) =>
    api('attempts', { learner, sessionId, skill, stage, answers }, status);
  const retest = ({ learner, sessionId, skill }, status) => api('retests', { learner, sessionId, skill }, status);
  const remove = () => fetch(base + 'media/' + pdf.id, { method: 'DELETE' });
  return { api, boot, calls, pdf, topic, submit, retest, remove };
}

test('HTTP 自定义知识点先诊断再追问，复测全对后跨午夜重启并验证掌握', async t => {
  const { api, boot, calls, pdf, topic, submit, retest } = await fixture(t);
  const first = await topic();
  const { skill } = first;
  assert.match(skill, /^custom-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/);
  assert.equal(first.kind, 'diagnosis');
  assert.equal(first.stage, 'first');
  assert.equal(first.source.id, pdf.id);
  assert.equal(first.source.page, 1);
  assert.equal(first.questions.length, 1);
  assert.equal(first.questions[0].options.length, 4);
  assert.ok(JSON.stringify(calls[0]).includes(title));
  hidden(first);
  const progress = () => api('reviews?learner=me&skill=' + skill);
  const [point] = custom(await api('reviews?learner=me'));
  assert.equal(point.id, skill);
  assert.equal(point.title, title);
  assert.equal(point.custom, true);
  assert.equal(point.diagnosis.sessionId, first.sessionId);
  assert.equal(point.mastery.level, 'unassessed');
  assert.equal(point.activeId, null);
  assert.deepEqual(point.tasks, []);

  const followup = await submit(first, [0]);
  assert.equal(followup.stage, 'followup');
  assert.equal(followup.questions.length, 2);
  hidden(followup);
  await boot();
  const resumed = await api('practice/' + first.sessionId + '?learner=me');
  assert.deepEqual(resumed.questions, followup.questions);
  hidden(resumed);
  assert.equal((await progress()).diagnosis.stage, 'followup');
  const done = await submit(resumed, key.slice(1));
  assert.equal(done.stage, 'done');
  assert.deepEqual(done.attempts[1].correct, [true, true]);
  assert.equal(done.attempts[0].questions[0].answer, key[0]);
  assert.equal(calls.length, 1);

  const testSet = await retest(done);
  assert.equal(testSet.kind, 'assessment');
  assert.equal(testSet.mode, 'retest');
  assert.equal(testSet.skill, skill);
  assert.equal(testSet.parentId, done.sessionId);
  assert.deepEqual(testSet.questions, quiz(2).questions.map(({ prompt, options }) => ({ prompt, options })));
  hidden(testSet);
  assert.equal((await progress()).activeId, testSet.sessionId);
  assert.equal((await retest(done)).sessionId, testSet.sessionId);
  assert.equal(calls.length, 2);
  const passed = await submit(testSet, key);
  const scheduled = await progress();
  assert.equal(scheduled.mastery.level, 'passed');
  assert.equal(scheduled.mastery.evidenceId, passed.sessionId);
  assert.deepEqual(scheduled.tasks.map(x => [x.kind, x.ready, x.dueAt]), [['tomorrow', false, midnight]]);
  await retest(passed, 409);
  assert.equal(calls.length, 2);

  await boot(midnight);
  assert.equal((await progress()).tasks[0].ready, true);
  const tomorrow = await retest(passed);
  assert.equal(tomorrow.mode, 'tomorrow');
  assert.equal(tomorrow.skill, skill);
  assert.notDeepEqual(tomorrow.questions, testSet.questions);
  hidden(tomorrow);
  await submit(tomorrow, key);
  const verified = await progress();
  assert.equal(verified.mastery.level, 'verified');
  assert.equal(verified.mastery.evidenceId, tomorrow.sessionId);
  assert.equal(verified.activeId, null);
  assert.deepEqual(verified.tasks, []);
  assert.equal(calls.length, 3);
  assert.deepEqual((await api('history')).quizzes, []);
});

test('HTTP 自定义知识点可再次诊断，历史和进度按知识点、档案隔离', async t => {
  const { api, calls, pdf, topic, submit, retest } = await fixture(t);
  const original = await api('practice', { learner: 'me', id: pdf.id, ...pdf.suggestedPages }, 201);
  const first = await topic();
  const { skill } = first;
  await topic({ title }, 409);
  assert.equal(calls.length, 1);
  await submit({ ...first, skill: original.skill }, [1], 400);
  await submit({ ...first, learner: 'peer' }, [1], 404);
  const done = await submit(first, [1]);
  assert.equal(done.stage, 'done');
  await retest({ ...done, learner: 'peer' }, 404);
  assert.deepEqual(custom(await api('reviews?learner=peer')), []);
  const peer = await topic({ title, learner: 'peer' });
  assert.notEqual(peer.skill, skill);
  const next = await topic({ skill });
  assert.equal(next.skill, skill);
  assert.notEqual(next.sessionId, first.sessionId);
  const mine = await api('reviews?learner=me');
  assert.deepEqual(custom(mine).map(s => s.diagnosis.sessionId), [next.sessionId]);
  assert.equal(mine.skills.find(s => s.id === original.skill).diagnosis.sessionId, original.sessionId);
  assert.deepEqual(custom(await api('reviews?learner=peer')).map(s => s.id), [peer.skill]);
  const summary = 'practice?view=summary&learner=me&skill=';
  const history = await api(summary + skill);
  assert.deepEqual(history.sessions.map(s => s.sessionId), [next.sessionId, first.sessionId]);
  assert.deepEqual((await api(summary + original.skill)).sessions.map(s => s.sessionId), [original.sessionId]);
  hidden(history.detail);
});

test('HTTP 自定义知识点拒绝跨轮复用首诊题干，失败保留原待办，其他知识点不受影响', async t => {
  const { api, topic, submit, retest, boot } = await fixture(t, round => {
    const batch = quiz([3, 4, 5].includes(round) ? 1 : round);
    if (round === 3) batch.questions[0].prompt = batch.questions[0].prompt.replace('1', ' １ ');
    return batch;
  });
  const first = await topic();
  const passed = await submit(await retest(await submit(first, [1])), key);
  await boot(midnight);
  await retest(passed, 422);
  await topic({ skill: first.skill }, 422);
  const other = await topic({ title: '另一知识点' });
  assert.notEqual(other.skill, first.skill);
  const progress = await api('reviews?learner=me&skill=' + first.skill);
  assert.equal(progress.tasks[0].ready, true);
  assert.equal(progress.activeId, null);
  assert.equal((await retest(passed)).mode, 'tomorrow');
  assert.doesNotMatch(passed.recommendation.reason, /两组推演/);
});

test('HTTP 未配置模型时不创建自定义知识点', async t => {
  const { api, topic } = await fixture(t, null);
  await topic({ title }, 503);
  assert.deepEqual(custom(await api('reviews?learner=me')), []);
  assert.deepEqual((await api('practice?learner=me')).sessions, []);
});

test('HTTP 证据不足或题干重复时拒绝整轮，失败后可用原名重试', async t => {
  const { api, topic } = await fixture(t, round => {
    if (round === 1) return { insufficient: '本页没有讲解首轮规则。' };
    const batch = quiz(round);
    if (round === 2) batch.questions[2].prompt = batch.questions[0].prompt;
    return batch;
  });
  for (let i = 0; i < 2; i++) {
    await topic({ title }, 422);
    assert.deepEqual(custom(await api('reviews?learner=me')), []);
    assert.deepEqual((await api('practice?learner=me')).sessions, []);
  }
  const first = await topic();
  assert.deepEqual(custom(await api('reviews?learner=me')).map(s => s.id), [first.skill]);
});

test('HTTP 原件删除后保留自定义诊断，阻止提交和再次出题', async t => {
  const { api, topic, submit, retest, calls, remove } = await fixture(t);
  const done = await submit(await topic(), [1]);
  const pending = await topic({ skill: done.skill });
  assert.equal((await remove()).status, 200);
  assert.equal((await api('practice/' + done.sessionId)).available, false);
  assert.equal((await api('reviews?learner=me&skill=' + done.skill)).diagnosis.available, false);
  await submit(pending, [1], 410);
  await retest(done, 410);
  assert.equal(calls.length, 2);
});
