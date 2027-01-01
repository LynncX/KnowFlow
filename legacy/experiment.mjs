import { textBlock, imageBlock } from './ai.mjs';
import { checkBlocks } from './components.mjs';
import { pageText } from './media.mjs';

const KINDS = new Set(['figure', 'formula', 'selection', 'page']);
const MAX_CODE = 16_384;

function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function cleanText(value, max, required = true) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length > max || (required && !text)) return null;
  return text;
}

// Returns normalized display-only experiment or null. Never returns rejected code.
export function checkExperiment(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.insufficient === 'string' && raw.insufficient.trim()) {
    return cleanText(raw.insufficient, 400) ? { insufficient: raw.insufficient.trim() } : null;
  }
  const title = cleanText(raw.title, 160), task = cleanText(raw.task, 600), assumptions = cleanText(raw.assumptions, 600);
  if (!title || !task || !assumptions) return null;
  const result = { title, task, assumptions };
  if (raw.prediction !== undefined) {
    const p = raw.prediction;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
    const question = cleanText(p.question, 400), explanation = cleanText(p.explanation, 800);
    if (!question || !explanation || !Array.isArray(p.options) || p.options.length < 2 || p.options.length > 4) return null;
    const options = p.options.map(option => cleanText(option, 240));
    if (options.some(option => !option) || new Set(options).size !== options.length) return null;
    if (!Number.isInteger(p.correctIndex) || p.correctIndex < 0 || p.correctIndex >= options.length) return null;
    result.prediction = { question, options, correctIndex: p.correctIndex, explanation };
  }
  const block = raw.block;
  if (!block || typeof block !== 'object' || Array.isArray(block) || (block.type !== 'html' && block.kind !== 'html')) return null;
  if (typeof block.code !== 'string' || block.code.length > MAX_CODE) return null;
  const blockTitle = cleanText(block.title ?? title, 200);
  if (!blockTitle) return null;
  const warnings = [];
  const checked = checkBlocks({ blocks: [{ kind: 'html', title: blockTitle, code: block.code, height: block.height }] }, new Map(), message => warnings.push(message));
  if (!checked?.[0]) return null;
  const html = checked[0];
  result.block = { type: 'html', title: html.title || blockTitle, code: html.code, height: html.height };
  return result;
}

export function checkExperimentTarget(target) {
  if (!target || typeof target !== 'object' || Array.isArray(target) || !KINDS.has(target.kind)) {
    fail(400, 'target.kind 必须是 figure、formula、selection 或 page。');
  }
  const text = target.text === undefined ? '' : cleanText(target.text, 2000, false);
  if (text === null) fail(400, 'target.text 必须是不超过 2000 字的文本。');
  if (target.kind === 'selection' && !text) fail(400, '划选生成实验需要 target.text。');
  let bbox;
  if (target.bbox !== undefined) {
    if (!Array.isArray(target.bbox) || target.bbox.length !== 4 || target.bbox.some(v => typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) ||
        target.bbox[0] >= target.bbox[2] || target.bbox[1] >= target.bbox[3]) {
      fail(400, 'target.bbox 必须是 [x1,y1,x2,y2] 归一化坐标，且满足 0≤x1<x2≤1、0≤y1<y2≤1。');
    }
    bbox = [...target.bbox];
  }
  return { kind: target.kind, ...(text ? { text } : {}), ...(bbox ? { bbox } : {}) };
}

export async function generateExperiment({ data, item, pathOf, image, complete, textOnly = false }) {
  if (item.kind !== 'pdf') fail(400, '教材对象实验目前仅支持 PDF 页面。');
  const page = data.page;
  if (!Number.isInteger(page) || page < 1 || page > item.pages.length) fail(400, '页码无效。');
  const target = checkExperimentTarget(data.target);
  const pageEvidence = String(await pageText(item, pathOf(item), page).catch(() => '') || '').trim().slice(0, 6000);
  const hasText = Boolean(pageEvidence || target.text);
  let bytes;
  if (!textOnly) bytes = await image(item, page, 1200);
  if (textOnly && !hasText) {
    return { insufficient: '纯文字模式下当前页和所选对象都没有可用正文；请关闭“仅使用文字”以发送页面图像，或先完成 OCR。' };
  }
  if (!textOnly && !bytes?.length && !hasText) {
    return { insufficient: '当前页既没有可用图像也没有正文证据，无法可靠生成实验。' };
  }
  const kindLabel = { figure: '插图', formula: '公式', selection: '用户划选文本', page: '整页内容' }[target.kind];
  const evidenceText = [
    '资料：' + item.name + '｜PDF 第 ' + page + ' 页',
    '目标类型：' + kindLabel + (target.bbox ? '｜页面归一化位置 [x1,y1,x2,y2]：' + JSON.stringify(target.bbox) : ''),
    target.text ? '目标文本：' + target.text : '',
    pageEvidence ? '本页正文证据：' + pageEvidence : '本页无正文文本',
    target.bbox && target.kind === 'figure' ? '已附整页图像；目标图形位于上述 bbox 内，请只围绕该区域教学。' : ''
  ].filter(Boolean).join('\n');
  const instruction = [
    '把给定的教材对象转化为一个可操作、可观察、可重置的小型学习实验。只依据所给证据与明确标注的示例假设，不按学科套模板，不声称还原原图未知参数。',
    '交互必须让学生至少改变一个参数/步骤/分类选择并立即看到可观察结果，并提供“重置”按钮恢复初始状态。使用原生 HTML/SVG/Canvas 与 addEventListener，不用内联 on* 属性。',
    '代码是自包含片段（不超过 16384 字符），必须包含 <svg> 或 <canvas> 作为可视化主体，不含 http(s) 外链、外部脚本、iframe 或 foreignObject。height 建议 360–720。',
    '模型只输出 JSON：{"title":"短标题","task":"学生要完成的操作与观察任务","assumptions":"说明哪些数值/结构是为了演示设定的示例假设","prediction":{"question":"可选先预测题","options":["2至4个互异选项"],"correctIndex":0,"explanation":"作答后才看的解释"},"block":{"type":"html","title":"实验名","code":"...","height":520}}。prediction 可整体省略；若证据不足则只返回 {"insufficient":"具体原因"}。'
  ].join('\n');
  const content = textOnly ? evidenceText : [textBlock(evidenceText), imageBlock(bytes)];
  let validationError = '模型返回不符合实验协议或包含不安全代码。';
  const validate = value => {
    const checked = checkExperiment(value);
    if (!checked) return null;
    return checked;
  };
  const returned = await complete(instruction, content, validate, { maxTokens: 12000 });
  const checked = validate(returned);
  if (!checked) fail(502, validationError);
  return checked;
}
