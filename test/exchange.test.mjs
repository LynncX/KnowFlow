import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { inspect } from '../legacy/media.mjs';
import {
  exchangeLesson, exchangeAdvice, makeExchangeVariant, exchangeFeedback, findRulePage
} from '../legacy/exchange.mjs';

const pages = { definition: 1, exchange: 3 };

test('首答和追问分开检查并列时的选择和直接交换', () => {
  const { kind, version, title, first, followup } = exchangeLesson;
  assert.equal(kind, 'sort');
  assert.equal(version, 'selection-exchange-v1');
  assert.equal(title, '首轮最小项与交换');
  assert.deepEqual(first.map(q => q.answer), [1]);
  assert.deepEqual(followup.map(q => q.answer), [0, 0]);
  assert.equal(first[0].options[1], '第 2 位');
  assert.equal(followup[0].options[0], '第 3 项');
  assert.equal(followup[1].options[0], '[1, 3B, 3A]');
  for (const q of followup) assert.equal(q.options[2], '不确定');
  for (const q of [...first, ...followup]) {
    assert.ok(q.explanation.length > 10);
    assert.doesNotMatch(q.prompt, /稳定性|严格更小/);
  }
});

test('诊断与复测按错因回看，兼容同页和手动选页', () => {
  for (const answers of [[], [2, 0], [1, 2], [0, 0]]) {
    assert.deepEqual(exchangeAdvice(answers, pages).pages, []);
  }
  assert.deepEqual(exchangeAdvice([1, 0], pages).pages, [1]);
  assert.deepEqual(exchangeAdvice([0, 1], pages).pages, [3]);
  assert.deepEqual(exchangeAdvice([1, 1], pages).pages, [1, 3]);
  const same = { definition: 9, exchange: 9 };
  assert.deepEqual(exchangeAdvice([1, 1], same).pages, [9]);
  assert.deepEqual(exchangeFeedback([false, false, false], same).pages, [9]);
  for (let bits = 0; bits < 8; bits++) {
    const correct = [1, 2, 4].map(mask => Boolean(bits & mask));
    const result = exchangeFeedback(correct, pages);
    const expected = [];
    if (!correct[0] || !correct[2]) expected.push(1);
    if (!correct[1]) expected.push(3);
    assert.deepEqual(result.pages, expected);
    if (expected.length) assert.ok(result.reason.length > 5);
  }
});

test('首轮规则页来自原件，排除目录、练习、否定句和只有交换示例的页', async () => {
  const file = fileURLToPath(new URL('../public/selection-sort.pdf', import.meta.url));
  const { pages } = await inspect(file, '.pdf');
  assert.equal(findRulePage(pages), 1);
  assert.equal(findRulePage(pages.slice(1)), null);
  const rule = '简单选择排序。未排序区首项作为候选项，只在遇到严格更小的数时更新候选项。';
  const noise = [
    '', '简单选择排序的候选项更新规则', '目录 ' + rule, '课后练习 ' + rule,
    '简单选择排序，遇到更小的值时不更新候选项。',
    '简单选择排序，遇到严格更小的值时是否更新候选项？',
    '简单选择排序，遇到严格更小的值才更新候选项，对吗？',
    '简单选择排序，遇到严格更小的数时不更新候选项。',
    '简单选择排序，遇到更小或相等的值时更新候选项。',
    '堆排序。遇到严格更小的数才更新候选项。'
  ];
  assert.equal(findRulePage(noise), null);
  assert.equal(findRulePage([...noise, rule.replace('更小', '更\u200b\n小')]), noise.length + 1);
  assert.equal(findRulePage(['直接选择排序。若新值严格小于当前候选值，则更新最小项的位置。']), 1);
});

// 直接用最小值和首次出现位置复算，独立于出题的扫描过程。
function readInput(q) {
  const input = q.prompt.match(/\[[\d, ]+\]/g);
  assert.equal(input.length, 1);
  const values = JSON.parse(input[0]);
  const min = Math.min(...values);
  return { values, min, pos: values.indexOf(min) };
}

test('连续 128 套新题无重复，逐题复算首个最小项、唯一一次交换及其解析', () => {
  const seen = new Set(), answers = [new Set(), new Set(), new Set()];
  const rules = new Map([
    ['扫描时', ['新值严格小于当前候选值', /相等时保留/]],
    ['首轮找到', ['检查完整个未排序区后', /最后一项/]],
    ['升序简单选择排序', ['未排序区的第一项', /第一项作为候选项/]]
  ]);
  const checked = new Set();
  for (let index = 0; index < 128; index++) {
    const group = makeExchangeVariant(index);
    assert.deepEqual(group, makeExchangeVariant(index));
    assert.equal(group.length, 3);
    for (const [i, q] of group.entries()) {
      assert.deepEqual(Object.keys(q).sort(), ['answer', 'explanation', 'options', 'prompt']);
      assert.equal(q.options.length, 2);
      assert.notEqual(q.options[0], q.options[1]);
      assert.ok([0, 1].includes(q.answer));
      answers[i].add(q.answer);
      assert.ok(q.explanation.length > 10);
      assert.doesNotMatch(q.prompt, /正确答案|解析|稳定性|严格更小/);
      assert.ok(!q.prompt.includes(q.options[q.answer]));
    }
    const [select, swap, reason] = group;
    for (const q of [select, swap]) {
      assert.ok(!seen.has(q.prompt));
      seen.add(q.prompt);
    }
    const a = readInput(select);
    const other = a.values.lastIndexOf(a.min);
    assert.ok(other > a.pos);
    assert.equal(select.options[select.answer], '第 ' + (a.pos + 1) + ' 项');
    assert.equal(select.options[1 - select.answer], '第 ' + (other + 1) + ' 项');
    assert.ok(select.explanation.includes(select.options[select.answer]));
    assert.match(select.explanation, /相等|同样大/);

    const { values, min, pos } = readInput(swap);
    assert.notDeepEqual(a.values, values);
    assert.ok(pos >= 2);
    const expected = [...values];
    expected[0] = min;
    expected[pos] = values[0];
    assert.deepEqual(JSON.parse(swap.options[swap.answer]), expected);
    assert.deepEqual(JSON.parse(swap.options[1 - swap.answer]), [min, ...values.filter((_, i) => i !== pos)]);
    assert.ok(swap.explanation.includes(swap.options[swap.answer]));
    assert.match(swap.explanation, /交换/);
    const prefix = [...rules.keys()].find(key => reason.prompt.startsWith(key));
    assert.ok(prefix, reason.prompt);
    const [choice, evidence] = rules.get(prefix);
    assert.equal(reason.options[reason.answer], choice);
    assert.match(reason.explanation, evidence);
    checked.add(choice);
  }
  assert.equal(checked.size, rules.size);
  assert.deepEqual(answers.map(set => set.size), [2, 2, 2]);
  for (const index of [-1, 1.1, '2', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => makeExchangeVariant(index), RangeError);
  }
});
