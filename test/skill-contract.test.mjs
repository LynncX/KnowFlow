import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPractice } from '../practice.mjs';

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
