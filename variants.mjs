// A 和 B 都代表关键字 4。每对输入包含一次保序和一次逆序。
const pairs = [
  ['1AB2', 'A12B'], ['51AB', 'A5B1'], ['25A1B', 'AB251'], ['5A1B2', '15AB2'],
  ['2AB1', 'AB12'], ['2A56B', 'A5B62'], ['A52B1', 'A512B'], ['2A1B', 'A1B2']
];

function trace(pattern, offset) {
  const records = [...pattern].map(token => token === 'A' || token === 'B'
    ? (4 + offset) + token : String(Number(token) + offset));
  const input = records.join(', ');
  const steps = [];
  for (let i = 0; i < records.length - 1; i++) {
    let min = i;
    for (let j = i + 1; j < records.length; j++) {
      if (parseInt(records[j], 10) < parseInt(records[min], 10)) min = j;
    }
    if (min === i) continue;
    steps.push(`第 ${i + 1} 轮交换 ${records[i]} 和 ${records[min]}`);
    [records[i], records[min]] = [records[min], records[i]];
  }
  const answer = records.find(value => /[AB]$/.test(value)).endsWith('A') ? 0 : 1;
  return {
    prompt: `输入 [${input}]，排序结束时哪条记录在前？`,
    options: ['A 在前', 'B 在前'], answer,
    explanation: `${steps.join('，')}。最终为 [${records.join(', ')}]，等值记录的先后顺序${answer ? '颠倒' : '保持不变'}。`
  };
}

export function makeVariant(index) {
  if (!Number.isSafeInteger(index) || index < 0) throw new RangeError('题组编号必须是非负整数。');
  const slot = index % pairs.length;
  const cycle = Math.floor(index / pairs.length);
  const questions = pairs[slot].map(pattern => trace(pattern, cycle + slot));
  if (cycle % 2) questions.reverse();
  questions[0].prompt = '两题都用简单选择排序，只比较数字。每轮从左到右扫描，仅在遇到严格更小的值时更新最小项，再与未排序区首项直接交换。' + questions[0].prompt;

  const example = questions.findIndex(q => q.answer === 1) + 1;
  const options = ['只要有一次等值记录逆序，就能推翻“一定稳定”。', '只要有一次等值记录保序，就能证明“一定稳定”。'];
  const answer = [0, 1, 0, 1, 1, 0, 0, 1][(slot + cycle) % pairs.length];
  questions.push({
    prompt: '根据两组结果，怎样判断这种排序是否保证稳定？',
    options: answer ? options.reverse() : options, answer,
    explanation: `第 ${example} 组中 B 最终排在 A 前面，一个反例就能推翻“一定稳定”。另一组保序只能说明这一次没有逆序。`
  });
  return questions;
}
