import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPractice } from '../legacy/practice.mjs';
import { makeVariant } from '../legacy/variants.mjs';

test('同点新一轮隔日通过后，队列可继续更早的追问', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'kf-topics-'));
  let now = new Date(2026, 11, 31, 12).getTime();
  const db = openPractice(dir, () => true, () => now);
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  const pdf = { id: 'a', kind: 'pdf', pages: ['定义', '交换'], name: '排序' };
  const answer = (session, answers) => db.submit({ sessionId: session.sessionId, stage: 'first', answers });
  const diagnose = key => answer(db.startSort(pdf, { definition: 1, exchange: 2 }), [key]);
  const a = diagnose(0), b = diagnose(1);
  const first = answer(db.retest(b), makeVariant(0).map(q => q.answer));
  now += 86400000;
  const last = answer(db.retest(first), makeVariant(1).map(q => q.answer));
  const { mastery, diagnosis } = db.reviews().skills[0];
  assert.equal(mastery.evidenceId, last.sessionId);
  assert.equal(mastery.level, 'verified');
  assert.equal(diagnosis.sessionId, a.sessionId);
  assert.equal(diagnosis.stage, 'followup');
});

test('同档案的新诊断不覆盖原点成绩，两个知识点可以各有一个未交卷复测', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'kf-topics-'));
  const db = openPractice(dir, () => true);
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  const pdf = { id: 'a', kind: 'pdf', pages: ['规则', '定义', '交换'], name: '排序' };
  const a = 'selection-sort-stability', b = 'selection-sort-exchange';
  const start = skill => db.startSort(pdf, { skill, definition: skill === a ? 2 : 1, exchange: 3 });
  const pass = s => db.submit({ sessionId: s.sessionId, stage: 'first', answers: [1] });
  const one = pass(start(a)), two = pass(start(b));
  assert.notEqual(one.title, two.title);
  const first = db.retest(one), second = db.retest(two);
  const fresh = pass(start(a));
  assert.throws(() => db.retest(fresh), { status: 409 });
  const list = db.reviews('me').skills;
  assert.deepEqual(list.map(s => s.activeId), [first.sessionId, second.sessionId]);
  assert.deepEqual(list.map(s => s.diagnosis.sessionId), [fresh.sessionId, two.sessionId]);
  assert.deepEqual(list.map(s => s.mastery.level), ['unassessed', 'unassessed']);
  assert.deepEqual(list.map(s => s.diagnosis.childId), [null, second.sessionId]);
  assert.doesNotMatch(JSON.stringify(list), /"answers?"|"questions"|"explanation"/);
});
