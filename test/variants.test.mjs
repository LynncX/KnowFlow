import test from 'node:test';
import assert from 'node:assert/strict';
import { makeVariant } from '../legacy/variants.mjs';

test('首套采用方案中的两道变式，正确答案与交换轮次一致', () => {
  const questions = makeVariant(0);
  assert.deepEqual(questions.map(q => q.answer), [1, 0, 0]);
  assert.match(questions[0].prompt, /\[1, 4A, 4B, 2\]/);
  assert.match(questions[1].prompt, /\[4A, 1, 2, 4B\]/);
  assert.match(questions[0].explanation, /第 2 轮交换 4A 和 2/);
  assert.match(questions[1].explanation, /第 1 轮交换 4A 和 1，第 2 轮交换 4A 和 2/);
});

test('连续 100 套无重复输入，每套都包含保序和逆序，答案与独立推演一致', () => {
  const inputs = new Set(), patterns = new Set();
  for (let index = 0; index < 100; index++) {
    const questions = makeVariant(index);
    assert.deepEqual(makeVariant(index), questions);
    assert.equal(questions.length, 3);
    patterns.add(questions.map(q => q.answer).join(''));
    const results = questions.slice(0, 2).map(q => {
      const input = q.prompt.match(/\[([^\]]+)\]/)[1];
      assert.ok(!inputs.has(input));
      inputs.add(input);
      const items = input.split(', ');
      assert.match(input, /A.*B/);
      // 按未排序后缀的最小数字找第一次出现的位置，独立核对交换过程。
      const keys = items.map(s => Number(s.replace(/[AB]/, '')));
      assert.equal(keys[items.findIndex(s => s.endsWith('A'))], keys[items.findIndex(s => s.endsWith('B'))]);
      for (let i = 0; i < items.length; i++) {
        const j = keys.indexOf(Math.min(...keys.slice(i)), i);
        [keys[i], keys[j]] = [keys[j], keys[i]];
        [items[i], items[j]] = [items[j], items[i]];
      }
      const reversed = /B.*A/.test(items.join());
      assert.equal(q.options[q.answer], reversed ? 'B 在前' : 'A 在前');
      assert.ok(q.explanation.includes('[' + items.join(', ') + ']'));
      return reversed;
    });
    assert.notEqual(results[0], results[1]);
    const reason = questions[2];
    assert.match(reason.options[reason.answer], /逆序.*推翻/);
    assert.ok(reason.explanation.includes(`第 ${results.indexOf(true) + 1} 组`));
  }
  assert.equal(patterns.size, 4);
});

test('拒绝无效题组编号', () => {
  for (const index of [-1, 0.5, NaN, '1']) assert.throws(() => makeVariant(index), RangeError);
});
