import { makeVariant } from './variants.mjs';
import { exchangeLesson, makeExchangeVariant, exchangeAdvice, exchangeFeedback, findRulePage } from './exchange.mjs';
import { findSortPages } from './anchors.mjs';

const sortLesson = {
  kind: 'sort', version: 'selection-sort-v1', title: '简单选择排序的稳定性',
  first: [{
    prompt: '每轮从左到右找出未排序区的最小项，只在遇到严格更小的值时更新位置，再将最小项与区首直接交换。这种简单选择排序一定稳定吗？',
    options: ['一定稳定', '不一定稳定'], answer: 1,
    explanation: '直接交换可能改变两条等值记录原来的先后顺序。'
  }],
  followup: [{
    prompt: '输入 [3A, 3B, 1]，第一轮结束时怎么排？只比较数字，字母标记记录身份。',
    options: ['[1, 3B, 3A]', '[1, 3A, 3B]', '不确定'], answer: 0,
    explanation: '1 和 3A 交换，3B 留在原位。第二轮两个 3 相等，不再交换。'
  }, {
    prompt: '如果排序结束时两条等值记录的先后顺序颠倒，能推翻“一定稳定”吗？',
    options: ['能', '不能', '不确定'], answer: 0,
    explanation: '稳定要求所有输入中的等值记录都保持原有的先后，一个反例就足够。'
  }]
};

function followupAdvice(answers, { definition, exchange }) {
  if (!answers.length || answers.includes(2)) return {
    title: '证据不足，自己选一页', pages: [],
    reason: '这次跳过了追问或有一项不确定。先保留判断，你可以自由查看定义或交换过程。'
  };
  const [order, claim] = answers;
  if (order && claim) return {
    title: '先看交换，再核对定义', pages: [...new Set([exchange, definition])],
    reason: '两步都值得核对。先找出 1 换走了谁，再判断最终的先后顺序对稳定性意味着什么。'
  };
  if (order) return {
    title: '先看首轮交换', pages: [exchange],
    reason: '你能用逆序反例推翻稳定性，但把 3A 放在了 3B 前面。沿着原课的交换步骤，追踪 3A 移到了哪里。'
  };
  if (claim) return {
    title: '先看稳定性的定义', pages: [definition],
    reason: '你算对了第一次交换，却认为逆序不能推翻稳定性。请核对定义中对等值记录先后顺序的要求。'
  };
  return { title: '两格都答对了', pages: [], reason: '这次判断与首答不同，可以直接换例检验，也可以自己选一页回看。' };
}

function stabilityFeedback(correct, { definition, exchange }) {
  const orderWrong = !correct[0] || !correct[1];
  const pages = [...new Set([...(orderWrong ? [exchange] : []), ...(!correct[2] ? [definition] : [])])];
  const reason = [
    orderWrong && '按轮次跟踪两条等值记录，直到排序结束。',
    !correct[2] && '想一想，判断“一定稳定”需要检查哪些输入。'
  ].filter(Boolean).join('');
  return { reason, pages };
}

export const promptKey = prompt => prompt.normalize('NFKC').replace(/\s+/gu, '');

export const defaultSkill = 'selection-sort-stability';
const catalog = [
  {
    id: defaultSkill, title: '排序稳定性', pageLabels: ['稳定性定义', '首轮交换'],
    lesson: sortLesson, variant: makeVariant, variantVersion: 'selection-variant-v1',
    advice: followupAdvice, feedback: stabilityFeedback,
    success: '直接交换可能改变等值记录的相对次序。需要时可以回看原课。',
    suggest: (_, pages) => pages
  },
  {
    id: 'selection-sort-exchange', title: exchangeLesson.title, pageLabels: ['最小项选择规则', '首轮交换'],
    lesson: exchangeLesson, variant: makeExchangeVariant, variantVersion: 'exchange-variant-v1',
    advice: exchangeAdvice, feedback: exchangeFeedback,
    success: '严格更小时才更新候选项，扫描结束后再与未排序区的首项交换。',
    suggest: (texts, pages) => ({ definition: findRulePage(texts), exchange: pages.exchange })
  }
];
const byId = new Map(catalog.map(skill => [skill.id, skill]));

export function getSkill(id = defaultSkill) {
  const entry = byId.get(id);
  if (!entry) throw Object.assign(new Error('请选择已支持的知识点。'), { status: 400 });
  return entry;
}

// A missing skill on legacy diagnostics means stability. Free-form AI quizzes are separate.
export function skillOf(spec) {
  return spec.kind === 'quiz' ? null : spec.skill ?? defaultSkill;
}
export const topics = catalog.map(({ id, title, pageLabels }) => ({ id, title, pageLabels }));

export function suggestions(texts) {
  const pages = findSortPages(texts);
  return Object.fromEntries(catalog.map(entry => [entry.id, entry.suggest(texts, pages)]));
}
