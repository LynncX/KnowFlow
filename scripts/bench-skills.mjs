// Node 24，默认测当前版本。--before 只测可选的本地单知识点快照。
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const before = process.argv.includes('--before');
const { openPractice } = await import(before ? '../.temp/multi-metrics/before/practice.mjs' : '../legacy/practice.mjs');
const learner = 'me', now = new Date(2026, 11, 25, 12).getTime();
const warmup = 5, iterations = 31;
const id = (i, type = 1) => type + '0000000-0000-4000-8000-' + String(i).padStart(12, '0');
const item = { id: id(1, 3), name: '简单选择排序.pdf', kind: 'pdf', pages: Array(12).fill('') };
const builtins = ['selection-sort-stability', 'selection-sort-exchange'];

function questions(base) {
  return [1, 2, 3].map(n => ({
    prompt: `${base} + ${n} 等于多少？`, options: [0, 1, 2, 3].map(i => String(base + i)),
    answer: n, explanation: `从 ${base} 增加 ${n} 得到 ${base + n}。`
  }));
}

// 每个知识点通过实际接口生成、作答和判分。仅复制已通过的复测，保留自定义知识点注册表。
function seed(db, sql, index) {
  const skill = builtins[index], title = '合成练习 ' + index;
  const first = skill ? db.startSort(item, { learner, skill, definition: 2, exchange: 4 })
    : db.saveTopic(db.prepareTopic(item, { learner, title, page: 1 }), questions(index));
  const snapshot = sql.prepare('SELECT snapshot FROM practice_sessions WHERE id = ?');
  function pass({ sessionId }) {
    const spec = JSON.parse(snapshot.get(sessionId).snapshot);
    const answers = spec.first.map(q => q.answer);
    const result = db.submit({ learner, sessionId, stage: 'first', answers });
    assert.equal(result.stage, 'done');
    return spec;
  }
  pass(first);
  const test = db.retest({ learner, sessionId: first.sessionId }, skill ? undefined : questions(index + 10));
  const spec = pass(test);
  assert.equal(spec.skill, skill ?? first.skill);
  assert.equal(spec.version, ['selection-variant-v1', 'exchange-variant-v1'][index] ?? 'custom-variant-v1');
  const row = sql.prepare('SELECT attempts FROM practice_sessions WHERE id = ?').get(test.sessionId);
  const [attempt] = JSON.parse(row.attempts);
  assert.equal(attempt.outcome.score, 3);
  assert.equal(attempt.outcome.level, 'passed');
  return { spec, attempt };
}

function measure(read) {
  let result;
  const samples = [];
  for (let i = -warmup; i < iterations; i++) {
    const start = performance.now();
    result = read();
    const elapsed = performance.now() - start;
    if (i >= 0) samples.push(elapsed);
  }
  samples.sort((a, b) => a - b);
  const percentile = p => +samples[Math.ceil(p * iterations) - 1].toFixed(4);
  const bytes = Buffer.byteLength(JSON.stringify(result));
  return { result, stats: { medianMs: percentile(0.5), p95Ms: percentile(0.95), bytes } };
}

function benchmark(db, sql, activeSkills) {
  const templates = Array.from({ length: activeSkills }, (_, i) => seed(db, sql, i));
  sql.exec('DELETE FROM practice_sessions');
  const insert = sql.prepare('INSERT INTO practice_sessions(id,learner,snapshot,attempts,updated) VALUES (?,?,?,?,?)');
  let count = 0;
  return [10, 1000, 10000].map(total => {
    sql.exec('BEGIN');
    // 各档均分轮数，最新一轮固定为稳定性，确保详情可比。
    while (count < total) {
      const i = ++count, updated = now - 10000 + i;
      const { spec, attempt } = templates[(total - i) % activeSkills];
      insert.run(id(i), learner, JSON.stringify({ ...spec, parentId: id(i, 2) }),
        JSON.stringify([{ ...attempt, submittedAt: updated }]), updated);
    }
    sql.exec('COMMIT');
    const latest = id(total);
    const reviews = measure(() => db.reviews(learner));
    const summary = measure(() => db.summary(learner, { limit: 30 }));
    const detail = measure(() => db.detail(learner, latest));
    const { sessions, review } = summary.result;
    assert.equal(sessions.length, Math.min(total, 30));
    assert.equal(sessions[0].sessionId, latest);
    assert.deepEqual(summary.result.detail, detail.result);
    assert.equal(detail.result.attempts[0].outcome.score, 3);
    assert.deepEqual(review, reviews.result);
    if (!before) assert.equal(review.skills.filter(s => s.tasks.length).length, activeSkills);
    templates.forEach(({ spec }, i) => {
      const state = before ? review : review.skills.find(s => s.id === spec.skill);
      assert.equal(state.mastery.evidenceId, id(total - i));
      assert.equal(state.mastery.score, 3);
      assert.equal(state.tasks.length, 1);
      if (!before) assert.equal(state.tasks[0].skill, spec.skill);
      assert.equal(state.tasks[0].sessionId, id(total - i));
      assert.equal(state.tasks[0].kind, 'tomorrow');
    });
    return { activeSkills, total, returned: sessions.length, reviews: reviews.stats, summary: summary.stats, detail: detail.stats };
  });
}

const rows = [];
for (const count of before ? [1] : [1, 2, 10]) {
  const directory = await mkdtemp(join(tmpdir(), 'knowflow-skills-'));
  let db, sql;
  try {
    db = openPractice(directory, () => true, () => now);
    sql = new DatabaseSync(join(directory, 'practice.sqlite'));
    rows.push(...benchmark(db, sql, count));
  } finally {
    sql?.close();
    db?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}
console.log(JSON.stringify({ before, node: process.version, sqlite: process.versions.sqlite, warmup, iterations, rows }));
