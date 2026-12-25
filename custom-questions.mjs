import { checkQuiz, imageBlock, textBlock, words } from './ai.mjs';
import { frameImage, pageText, transcript } from './media.mjs';
import { promptKey } from './skills.mjs';

function reject(message) {
  throw Object.assign(new Error(message), { status: 422 });
}

const tasks = {
  diagnosis: '本轮诊断按顺序出 1 道首题和 2 道追问。首题考查核心概念，追问分别检查两个容易混淆的步骤，各题能独立作答。',
  retest: '本轮为换例复测。',
  retry: '本轮为重练。',
  tomorrow: '本轮为次日复习。'
};

async function readEvidence(item, source, pathOf, image, textOnly) {
  if (item.id !== source.id || item.kind !== source.kind) reject('资料与所选位置不匹配，请重新选择。');
  const { page, time } = source;
  let label, text, bytes;
  if (item.kind === 'pdf') {
    if (!Number.isInteger(page) || page < 1 || page > item.pages.length) reject('请重新选择有效的 PDF 页码。');
    label = 'PDF 第 ' + page + ' 页';
    text = words(await pageText(item, pathOf(item), page), 7000);
    if (!textOnly) bytes = await image(item, page, 1400);
  } else {
    if (item.kind !== 'video' || !Number.isFinite(time) || time < 0 || time > item.duration)
      reject('请重新选择有效的视频时间点。');
    label = '视频 ' + time + ' 秒';
    text = transcript(item.cues ?? [], time - 35, time + 35, 5000);
    if (!textOnly) bytes = await frameImage(pathOf(item), item.stream, Math.min(time, Math.max(0, item.duration - 0.25)));
  }
  if (textOnly && !text.trim()) reject('仅文字模式需要本页正文或当前位置的字幕，请更换位置。');
  if (!text && !bytes?.length) reject('当前位置未读取到文字或图像，请换一个位置再试。');
  return { evidence: label + '\n' + text, bytes };
}

export async function generateQuestions({ item, source, title, mode, previous = [], pathOf, image, complete, textOnly = false }) {
  if (!Object.hasOwn(tasks, mode)) reject('请重新选择练习类型。');
  const { evidence, bytes } = await readEvidence(item, source, pathOf, image, textOnly).catch(error => {
    if (error.status) throw error;
    reject('无法读取当前位置的资料，请检查原件或更换位置后重试。');
  });
  const system = tasks[mode] + (mode === 'diagnosis' ? '' : '请用不同的新例子生成 3 道相互独立的新题。') +
    (textOnly ? '仅依据提供的文字，不推测画面。' : '仅依据当前位置的文字和图像。视频没有字幕时仅依据画面，不推测讲解。') +
    '为 title 指定的知识点生成 3 道不重复的单选题。' +
    'previous 是需要避开的旧题干，仅用于去重。不得只改措辞或调换选项。' +
    '若主题不符或证据不足，返回 {"insufficient":"原因"}。' +
    '每题有 4 个互异选项，只有一个正确答案。answer 为从 0 开始的整数下标。解析要说明依据。' +
    '返回 {"questions":[{"prompt":"题干","options":["A","B","C","D"],"answer":0,"explanation":"解析"}]}。';
  const intro = JSON.stringify({ title, previous });
  const content = bytes?.length ? [textBlock(intro), textBlock(evidence), imageBlock(bytes)] : intro + '\n' + evidence;

  // complete retries null validation results as provider errors. Keep parsed quiz failures separate.
  const value = await complete(system, content, data => data ?? {});
  if (value?.insufficient) reject('当前位置的证据不足以生成三道题，请调整知识点或更换位置。');
  const quiz = checkQuiz(value);
  if (!quiz) reject('模型未生成三道完整的单选题，请重新出题。');
  const seen = new Set(previous.map(promptKey));
  for (const question of quiz.questions) {
    const key = promptKey(question.prompt);
    if (seen.has(key)) reject('模型生成了重复题干，请重新出题。');
    seen.add(key);
  }
  return quiz.questions;
}
