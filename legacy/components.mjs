import { words, checkQuiz } from './ai.mjs';
import { createRequire } from 'node:module';

// 服务端 KaTeX 渲染（vendored，零网络）：模型只输出 LaTeX，宿主渲染成受信 HTML。
const require = createRequire(import.meta.url);
const katex = require('../public/vendor/katex/katex.min.js');

const MAX_BLOCKS = 6;
const MAX_HTML_CHARS = 16_384;

export function renderMath(latex, display = false) {
  return katex.renderToString(latex, { displayMode: display, throwOnError: true, output: 'html' });
}

// answer 正文数学约定：$$…$$ 块级、$…$ 行内。其余文本 HTML 转义。
// 返回 null 表示没有数学片段（客户端退回纯文本渲染）。
export function mathTextToHtml(text) {
  const unescape = ch => ({ '&lt;': '<', '&gt;': '>', '&amp;': '&' }[ch]);
  const escaped = text.replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
  const pattern = /\$\$([^\n]+?)\$\$|\$([^\n$]+?)\$/g;
  const parts = [];
  let last = 0, match, rendered = false;
  while ((match = pattern.exec(escaped))) {
    parts.push(escaped.slice(last, match.index));
    const [whole, display, inline] = match;
    try {
      parts.push(renderMath((display ?? inline).replace(/&lt;|&gt;|&amp;/g, unescape), Boolean(display)));
      rendered = true;
    } catch {
      parts.push(whole);
    }
    last = match.index + whole.length;
  }
  parts.push(escaped.slice(last));
  return rendered ? parts.join('') : null;
}

export const blocksInstruction = '回答默认结构化组织：先用一两句话给直接结论，再用 blocks 呈现核心内容，最后按需补充说明。' +
  '出现对比、分类、多要点并列时必须用 table；出现推导、多步计算必须用 derivation；' +
  '涉及曲线、几何关系、系统行为、结构关系时优先用 diagram（mermaid，支持 flowchart 与 mindmap）或 html（自己写 SVG，适合根轨迹、阶跃响应这类坐标图形）；' +
  '定义新术语用 concept；需要就地检验理解用 quiz；引用资料里已有的公式或插图用 evidence。' +
  '数学公式写在 answer 里：行内用 $…$，独立成行用 $$…$$，标准 LaTeX。' +
  '可用组件（blocks 数组，最多 ' + MAX_BLOCKS + ' 个）：' +
  '{"kind":"concept","term":"术语","definition":"定义","refs":["a1"]}；' +
  '{"kind":"table","title":"标题","columns":["列名"],"rows":[["单元格"]]}；' +
  '{"kind":"derivation","title":"标题","steps":[{"label":"步骤","latex":"LaTeX"}]}；' +
  '{"kind":"diagram","title":"标题","mermaid":"flowchart TD; A[节点] --> B[节点]"} 或 {"kind":"diagram","mermaid":"mindmap\\n  root((主题))\\n    分支一"}；（mindmap 节点文本避免半角 [ ] ( ) 形状字符，引用标注写成文字或用全角括号）' +
  '{"kind":"chart","title":"标题","type":"line","xLabels":["1","2"],"series":[{"name":"阶跃响应","data":[0.1,0.5]}]}（type 可用 bar/line/scatter）；' +
  '{"kind":"evidence","etype":"formula","latex":"LaTeX","refs":["a1"]} 或 {"kind":"evidence","etype":"image","image":"图片文件名","refs":["a1"]}（引用资料中已有的公式/插图）；' +
  '{"kind":"html","title":"标题","code":"纯 SVG 绘图代码（不超过 16KB，只画图不写交互）"}。' +
  '图一律用 diagram 块输出 mermaid 源码，不要写 ```mermaid 代码围栏。' +
  'html 块允许自包含 <script>（运行在隔离沙箱），适合带滑块/按钮的交互图。图形代码务必从简：坐标轴用简单线条，数据点手工给定，总代码控制在 6KB 内。可通过 height 字段声明显示高度（像素，200-1200，默认 480；复杂图给足高度如 600-800，避免图形被裁切）。' +
  'html 块示例（零点可拖的根轨迹示意，滑块改 zero.cx 并重绘轨迹）：{"kind":"html","title":"根轨迹（拖动滑块移动零点）","code":"<svg viewBox=\'0 0 320 200\'><line x1=\'10\' y1=\'100\' x2=\'310\' y2=\'100\' stroke=\'#999\'/><line x1=\'160\' y1=\'10\' x2=\'160\' y2=\'190\' stroke=\'#999\'/><path id=\'loc\' d=\'M 240 100 C 260 60 260 140 240 100\' fill=\'none\' stroke=\'#14958a\' stroke-width=\'2\'/><circle id=\'z\' cx=\'120\' cy=\'100\' r=\'5\' fill=\'#e8590c\'/><text x=\'126\' y=\'96\' font-size=\'11\'>零点</text></svg><input id=\'zx\' type=\'range\' min=\'20\' max=\'150\' value=\'120\' style=\'width:100%\'><script>const z=document.getElementById(\'z\'),loc=document.getElementById(\'loc\'),zx=document.getElementById(\'zx\');zx.addEventListener(\'input\',()=>{const x=+zx.value;z.setAttribute(\'cx\',x);const bend=x<160?160-x:0;loc.setAttribute(\'d\',\'M 240 100 C \'+(240+40)+\' \'+(100-bend-40)+\' \'+(240+40)+\' \'+(100+bend+40)+\' 240 100\')});</script>"}。' +
  '不合格的块会被整体丢弃，answer 必须始终独立成立。';

function checkRefs(refs, anchors) {
  if (refs === undefined) return [];
  if (!Array.isArray(refs) || refs.length > 4) return null;
  const kept = [...new Set(refs.map(ref => words(ref, 8)))].filter(ref => anchors.has(ref));
  if (kept.length !== refs.filter(ref => words(ref, 8)).length) return null;
  return kept;
}

function checkConcept(raw, anchors) {
  const term = words(raw.term, 120), definition = words(raw.definition, 600);
  if (!term || !definition) return null;
  const refs = checkRefs(raw.refs, anchors);
  if (refs === null) return null;
  return { kind: 'concept', term, definition, ...(refs.length ? { refs } : {}) };
}

function checkTable(raw) {
  if (!Array.isArray(raw.columns) || !raw.columns.length || raw.columns.length > 6) return null;
  const columns = raw.columns.map(c => words(c, 120));
  if (columns.some(c => !c) || new Set(columns).size !== columns.length) return null;
  if (!Array.isArray(raw.rows) || !raw.rows.length || raw.rows.length > 8) return null;
  const rows = raw.rows.map(row => {
    if (!Array.isArray(row) || row.length !== columns.length) return null;
    return row.map(cell => words(cell, 200));
  });
  if (rows.some(row => row === null || row.some(cell => !cell))) return null;
  const title = words(raw.title, 200);
  return { kind: 'table', ...(title ? { title } : {}), columns, rows };
}

function checkDerivation(raw) {
  if (!Array.isArray(raw.steps) || !raw.steps.length || raw.steps.length > 8) return null;
  const steps = [];
  for (const step of raw.steps) {
    const latex = words(step?.latex, 600);
    if (!latex) return null;
    let html;
    try { html = renderMath(latex, true); }
    catch { html = null; } // 非法 LaTeX：保留源码由客户端回退显示，不因渲染失败丢块
    const label = words(step?.label, 150);
    steps.push({ ...(label ? { label } : {}), latex, ...(html ? { html } : {}) });
  }
  const title = words(raw.title, 200);
  return { kind: 'derivation', ...(title ? { title } : {}), steps };
}

function checkQuizBlock(raw) {
  const quiz = checkQuiz({ questions: raw.questions });
  return quiz ? { kind: 'quiz', questions: quiz.questions } : null;
}

function checkDiagram(raw) {
  const mermaid = words(raw.mermaid, 4000);
  if (!mermaid || !/^(flowchart|mindmap|graph)\b/i.test(mermaid)) return null;
  const title = words(raw.title, 200);
  return { kind: 'diagram', engine: /^mindmap/i.test(mermaid) ? 'mindmap' : 'flowchart', ...(title ? { title } : {}), mermaid };
}

function checkChart(raw) {
  const type = words(raw.type, 10);
  if (!['bar', 'line', 'scatter'].includes(type)) return null;
  if (!Array.isArray(raw.xLabels) || !raw.xLabels.length || raw.xLabels.length > 24) return null;
  const xLabels = raw.xLabels.map(x => words(x, 40));
  if (xLabels.some(x => !x)) return null;
  if (!Array.isArray(raw.series) || !raw.series.length || raw.series.length > 4) return null;
  const series = raw.series.map(entry => {
    const name = words(entry?.name, 80);
    if (!name || !Array.isArray(entry.data) || entry.data.length !== xLabels.length ||
        entry.data.some(v => typeof v !== 'number' || !Number.isFinite(v))) return null;
    return { name, data: entry.data };
  });
  if (series.some(entry => entry === null)) return null;
  const title = words(raw.title, 200);
  return { kind: 'chart', ...(title ? { title } : {}), type, xLabels, series };
}

function checkEvidence(raw, anchors) {
  const etype = words(raw.etype, 10);
  const refs = checkRefs(raw.refs, anchors);
  if (refs === null) return null;
  const title = words(raw.title, 200);
  if (etype === 'formula') {
    const latex = words(raw.latex, 600);
    if (!latex) return null;
    let html;
    try { html = renderMath(latex, true); }
    catch { html = null; } // 渲染失败降级为源码展示，块保留
    return { kind: 'evidence', etype, ...(title ? { title } : {}), latex, ...(html ? { html } : {}), ...(refs.length ? { refs } : {}) };
  }
  if (etype === 'image') {
    const image = words(raw.image, 120);
    if (!image || !/^[\w.-]+$/.test(image) || !/\.(jpg|jpeg|png)$/i.test(image)) return null;
    return { kind: 'evidence', etype, ...(title ? { title } : {}), image, ...(refs.length ? { refs } : {}) };
  }
  return null;
}

function checkHtml(raw) {
  let code = typeof raw.code === 'string' ? raw.code : '';
  if (!code) return null;
  const notes = [];
  // 清洗 1：剥 on* 内联事件属性（沙箱内应使用 addEventListener），保留其余内容
  const stripped = code.replace(/\s+on\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  if (stripped !== code) { code = stripped; notes.push('剥除 on* 内联事件'); }
  // 清洗 2：超限时去注释/压空白后复检
  if (code.length > MAX_HTML_CHARS) {
    code = code.replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ');
    notes.push('压缩空白与注释至 ' + code.length + ' 字符');
  }
  if (!code || code.length > MAX_HTML_CHARS) { notes.push('清洗后仍超 ' + MAX_HTML_CHARS + ' 字符上限'); return { reject: notes }; }
  // 硬性红线：外链、嵌 iframe、foreignObject（清洗无法消除，拒绝）
  // xmlns 命名空间是 SVG 必需的合法属性，先剥离再检查真实外链
  const withoutXmlns = code.replace(/\s+xmlns(:\w+)?\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ' ');
  if (/https?:\/\//i.test(withoutXmlns)) { notes.push('含外部 URL'); return { reject: notes }; }
  if (/<iframe|<foreignObject/i.test(code)) { notes.push('含嵌套 iframe/foreignObject'); return { reject: notes }; }
  if (!/<svg|<canvas/.test(code)) { notes.push('缺少 svg/canvas 主体'); return { reject: notes }; }
  const title = words(raw.title, 200);
  // 可选 height：模型按内容声明 iframe 高度，范围 200-1200px
  let height = 480;
  if (Number.isFinite(raw.height) && raw.height >= 200 && raw.height <= 1200) height = Math.round(raw.height);
  else if (raw.height !== undefined) notes.push('height 不在 200-1200 范围，使用默认 480');
  return { kind: 'html', ...(title ? { title } : {}), height, code, ...(notes.length ? { cleaned: notes } : {}) };
}

function checkBlock(raw, anchors) {
  switch (raw?.kind) {
    case 'concept': return checkConcept(raw, anchors);
    case 'table': return checkTable(raw);
    case 'derivation': return checkDerivation(raw);
    case 'quiz': return checkQuizBlock(raw);
    case 'diagram': return checkDiagram(raw);
    case 'chart': return checkChart(raw);
    case 'evidence': return checkEvidence(raw, anchors);
    case 'html': return checkHtml(raw);
    default: return null;
  }
}

// 返回 undefined 表示无可渲染块（优雅降级为纯文本）；逐块校验，丢弃的块 warn 出来。
export function checkBlocks(value, anchors, warn = () => {}) {
  if (value?.blocks === undefined) return undefined;
  if (!Array.isArray(value.blocks) || value.blocks.length > MAX_BLOCKS) {
    warn('blocks 整体不合格，已降级为纯文本。');
    return undefined;
  }
  const kept = [];
  for (const raw of value.blocks) {
    let block = null;
    try {
      const result = checkBlock(raw, anchors);
      if (result && result.reject) {
        warn('丢弃 ' + (raw?.kind ?? '未知') + ' 块（' + result.reject.join('；') + '）：' + JSON.stringify(raw)?.slice(0, 120));
        continue;
      }
      block = result;
    } catch (error) {
      warn('丢弃 ' + (raw?.kind ?? '未知') + ' 块（校验异常 ' + error.message + '）：' + JSON.stringify(raw)?.slice(0, 120));
      continue;
    }
    const cleanedNote = block?.cleaned ? '（清洗：' + block.cleaned.join('；') + '）' : '';
    if (block) kept.push(cleanedNote ? { ...block, cleaned: undefined } : block);
    if (cleanedNote) warn('保留 ' + raw?.kind + ' 块' + cleanedNote);
    if (!block) warn('丢弃不合格 ' + (raw?.kind ?? '未知') + ' 块：' + JSON.stringify(raw)?.slice(0, 120));
  }
  return kept.length ? kept : undefined;
}
