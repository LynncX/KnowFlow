export const exchangeLesson = {
  kind: 'sort', version: 'selection-exchange-v1', title: '首轮最小项与交换',
  first: [{
    prompt: '按课件中的升序简单选择排序，从左到右扫描 [6, 2, 5, 2]。首轮结束时，原来的 6 移到了哪里？',
    options: ['第 4 位', '第 2 位'], answer: 1,
    explanation: '第 2 位的 2 先成为候选项。末尾的 2 与它相等，候选位置不变。6 和第 2 位的 2 直接交换。'
  }],
  followup: [{
    prompt: '从左到右扫描 [4, 2, 1, 1]，升序简单选择排序首轮最终选中哪一项作为最小项？',
    options: ['第 3 项', '第 4 项', '不确定'], answer: 0,
    explanation: '第 3 项的 1 比 2 小，成为候选项。第 4 项与它相等，未满足严格更小的条件，仍选第 3 项。'
  }, {
    prompt: '对 [3A, 3B, 1] 做升序简单选择排序，首轮结束时的序列是哪一个？只比较数字，字母用来区分记录。',
    options: ['[1, 3B, 3A]', '[1, 3A, 3B]', '不确定'], answer: 0,
    explanation: '首轮选中 1，它与首项 3A 直接交换。3B 留在原位，得到 [1, 3B, 3A]。'
  }]
};

export function exchangeAdvice(answers, { definition, exchange }) {
  if (!answers.length || answers.includes(2)) return {
    title: '自己选一页回看', pages: [],
    reason: '追问已跳过或有一项不确定。可以先看候选项的更新规则，也可以先看首轮交换示例。'
  };
  const [selection, swap] = answers;
  if (selection && swap) return {
    title: '先选最小项，再看交换', pages: [...new Set([definition, exchange])],
    reason: '先比较两个 1，确定最后选中的位置。再回到课件的交换示例，跟踪 3A 和 3B 的去向。'
  };
  if (selection) return {
    title: '核对候选项的更新条件', pages: [definition],
    reason: '交换结果算对了。你选了后一个 1，回看课件中遇到相等的数时是否要更新候选项。'
  };
  if (swap) return {
    title: '回看首轮直接交换', pages: [exchange],
    reason: '你选对了第一个 1。回看交换示例，看看 3A 和 1 互换位置时，中间的 3B 有没有移动。'
  };
  return { title: '两项追问都答对了', pages: [], reason: '你选对了最小项，也算对了交换结果。可以换一组数独立试一试。' };
}

// 用两组不同的输入分别考查并列最小项和非相邻交换。
const examples = [
  ['5141', '6315'], ['42113', '7541'], ['36151', '48173'], ['62141', '95316'],
  ['8116', '37561'], ['75411', '5412'], ['41621', '65713'], ['53171', '86175']
];
const orders = [
  [0, 1, 0], [1, 0, 1], [1, 1, 1], [1, 0, 0],
  [0, 0, 1], [0, 0, 0], [1, 1, 0], [0, 1, 1]
];

const reasons = [
  {
    prompt: '扫描时，遇到什么情况才要更新候选项？',
    options: ['新值严格小于当前候选值', '新值小于或等于当前候选值'],
    explanation: '只有严格更小的值才能替代当前候选值。相等时保留先遇到的那一项。'
  }, {
    prompt: '首轮找到比首项小的记录后，什么时候才能确定最终的最小项？',
    options: ['检查完整个未排序区后', '找到第一条比首项小的记录后'],
    explanation: '未排序区后面还可能有更小的值，必须检查到最后一项才能确定最小项。'
  }, {
    prompt: '升序简单选择排序开始一轮扫描时，应该把哪一项作为初始候选项？',
    options: ['未排序区的第一项', '未排序区的最后一项'],
    explanation: '从左向右扫描，先把未排序区的第一项作为候选项，再依次与后面的项比较。'
  }
];

function question({ prompt, options, explanation }, answer) {
  return { prompt, options: answer ? [...options].reverse() : [...options], answer, explanation };
}

const sequence = values => '[' + values.join(', ') + ']';

function firstMinimum(values) {
  let pos = 0;
  for (let i = 1; i < values.length; i++) {
    if (values[i] < values[pos]) pos = i;
  }
  return pos;
}

export function makeExchangeVariant(index) {
  if (!Number.isSafeInteger(index) || index < 0) throw new RangeError('题组编号必须是非负整数。');
  const slot = index % examples.length;
  const cycle = Math.floor(index / examples.length);
  const [a, b] = examples[slot].map(pattern => [...pattern].map(n => Number(n) + cycle + slot));
  const first = firstMinimum(a), last = a.lastIndexOf(a[first]);
  const min = firstMinimum(b);
  const swapped = [...b];
  [swapped[0], swapped[min]] = [b[min], b[0]];
  const shifted = [...b];
  shifted.unshift(...shifted.splice(min, 1));

  // 各题独立调整正确选项的位置，按题组编号可重建。
  const [selection, swap, rule] = orders[(slot + cycle) % orders.length];
  return [
    question({
      prompt: `按课件的升序简单选择排序，从左到右扫描 ${sequence(a)}。首轮最终选中哪一项作为最小项？`,
      options: [`第 ${first + 1} 项`, `第 ${last + 1} 项`],
      explanation: `第 ${first + 1} 项的 ${a[first]} 先成为最小项。第 ${last + 1} 项与它相等，不满足严格更小的条件，保留第 ${first + 1} 项。`
    }, selection),
    question({
      prompt: `对 ${sequence(b)} 做升序简单选择排序，首轮结束时的序列是哪一个？`,
      options: [sequence(swapped), sequence(shifted)],
      explanation: `最小值 ${b[min]} 在第 ${min + 1} 位，与首项 ${b[0]} 直接交换。其余项留在原位，得到 ${sequence(swapped)}。`
    }, swap),
    question(reasons[index % reasons.length], rule)
  ];
}

export function exchangeFeedback([selection, swap, rule], { definition, exchange }) {
  const pages = new Set(), hints = [];
  if (!selection || !rule) pages.add(definition);
  if (!selection) hints.push('圈出并列最小项，核对相等时保留哪一项。');
  if (!rule) hints.push('核对初始候选项、扫描范围和更新条件。');
  if (!swap) {
    pages.add(exchange);
    hints.push('只交换区首和选中的最小项，检查其余位置是否保持不动。');
  }
  return { reason: hints.join(''), pages: [...pages] };
}

export function findRulePage(pages) {
  for (const [index, page] of pages.entries()) {
    const text = page.normalize('NFKC').replace(/[\s\u200b]/gu, '');
    if (!/(?:简单|直接)选择排序/.test(text) || /目录|主要内容|知识点汇总|练习|习题|测验/.test(text.slice(0, 40))) continue;
    // 同一句须同时说明严格比较和候选项更新，避免把标题和提问当成讲解。
    for (const sentence of text.split(/(?<=[。.!?;])/u)) {
      const update = /更新(?:当前)?(?:候选项?|最小项)(?:的?(?:位置|下标))?[。.!;]?$/.exec(sentence);
      if (!update) continue;
      const condition = sentence.slice(0, update.index).replace(/时?,?[才就则]?$/, '');
      if (/严格更小(?:的(?:数值?|值|元素|记录|项))?$|严格小于(?:当前)?(?:候选|最小)[项值]?$/.test(condition)) return index + 1;
    }
  }
  return null;
}
