import test from 'node:test';
import assert from 'node:assert/strict';
import { findSortPages } from '../legacy/anchors.mjs';

const definition = '排序的稳定性\n相同关键字的各条记录，应保持原来的相对次序。';
const exchange = '简单选择排序的首轮交换\n最小值是 1，它和第一项 3A 交换位置。第二轮两个数相等，不交换。';

test('页码随资料变化，优先选讲解页而非练习的通用规则', () => {
  const question = '简单选择排序练习　将最小记录与区首交换。它一定稳定吗？';
  const pages = [question, definition, exchange];
  assert.deepEqual(findSortPages(pages), { definition: 2, exchange: 3 });
  assert.deepEqual(findSortPages(['封面', ...pages]), { definition: 3, exchange: 4 });
  assert.deepEqual(findSortPages([exchange, definition]), { definition: 2, exchange: 1 });
});

test('不同排版与代码注释中的定义和操作也能定位', () => {
  const pages = [
    '排序算法的稳 定 性\n相 等 元 素原有的先后\n顺 序 不 变',
    '简单选择排\n序\n// 在未排序区选最小值\n// 与第 i 项互 换'
  ];
  assert.deepEqual(findSortPages(pages), { definition: 1, exchange: 2 });
});

test('在每页独立查证，不拼接跨页证据或从相似题材推断', () => {
  const pages = [
    '', '目录　简单选择排序　首轮交换　最小堆', '排序的稳定性',
    '相同关键字保持相对次序', '简单选择排序，找最小项', '首轮交换：最小项与区首互换',
    '排序算法比较　稳定性　简单选择排序：不稳定　归并排序：稳定',
    '选择排序　堆排序：最小堆需要交换', '简单选择排序的稳定变体，移动最小项到区首而不交换',
    '简单选择排序　最小值　交换次数　稳定性', '简单选择排序　稳定性　交换次数最小'
  ];
  assert.deepEqual(findSortPages(pages), { definition: null, exchange: null });
  assert.deepEqual(findSortPages([]), { definition: null, exchange: null });
});

test('只推荐有依据的部分，选到一页不推测另一页', () => {
  assert.deepEqual(findSortPages([definition]), { definition: 1, exchange: null });
  assert.deepEqual(findSortPages([exchange]), { definition: null, exchange: 1 });
});
