import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { learn } from '../legacy/learning.mjs';
import { openHistory } from '../legacy/history.mjs';
import { stopIndex } from '../legacy/media.mjs';

test('long textbook: model can expand a cropped hit; tool scope, page limits and history are enforced', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'knowflow-context-'));
  const history = await openHistory(directory);
  const item = { id: 'sample', kind: 'pdf', name: 'synthetic.pdf',
    pages: Array(681).fill('An overview of the subject.'),
    outline: [{ page: 178, title: '零点影响' }, { page: 181, title: 'Next chapter' }] };
  item.pages[177] = '附加零点改变系统的根轨迹。' + '补充说明。'.repeat(200) + '页尾的公式';
  t.after(async () => {
    stopIndex(item);
    await rm(directory, { recursive: true, force: true });
  });
  const args = { get: id => { assert.equal(id, item.id); return item; }, pathOf: () => join(directory, 'source.pdf'), history };
  const payload = { ids: [item.id], textOnly: true, goal: '零点影响' };
  let calls = 0;
  const plan = await learn('plan', payload, { ...args, complete(instruction, content, validate) {
    assert.equal(typeof content, 'string');
    assert.match(content, /第 178 页/);
    assert.ok(content.length < 30000);
    if (!calls++) {
      assert.doesNotMatch(content, /页尾的公式/);
      return validate({ lookup: [{ doc: 1, page: 178 }, { doc: 2, page: 1 }, { doc: 1, page: -1 }] });
    }
    assert.match(content, /页尾的公式/);
    const anchor = content.match(/(a\d+) .*第 178 页/)[1];
    return validate({ steps: [{ anchor, title: '附加零点', reason: '对照根轨迹', endPage: 180 }] });
  } });
  assert.equal(calls, 2);
  assert.deepEqual(plan.toolCalls, [{ name: item.name, page: 178 }]);
  assert.equal(plan.steps[0].endPage, 180);
  assert.equal(plan.steps[0].page, 178);
  await history.add('questions', { id: 'other', question: 'unrelated', answer: 'confidential' });
  await history.add('questions', { id: item.id, question: 'previous', answer: 'answer' });
  for (const useHistory of [true, false]) {
    await learn('ask', { ...payload, useHistory, id: item.id, page: 178, question: '解释零点影响' },
      { ...args, complete(instruction, content, validate) {
        assert.equal(content.includes('previous'), useHistory);
        assert.doesNotMatch(content, /confidential/);
        assert.match(content, /页尾的公式/);
        return validate({ answer: '测试答复' });
      } });
  }
});
