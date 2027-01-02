import { words, imageBlock, textBlock, checkPlan, checkQuiz } from './ai.mjs';
import { blocksInstruction, checkBlocks, mathTextToHtml } from './components.mjs';
import { searchMedia, pageText, frameText, pageImage, frameImage, spokenText } from './media.mjs';
import { formatTimestampZh } from './asr.mjs';

function fail(status, message) { throw Object.assign(new Error(message), { status }); }

const tasks = {
  plan: '根据基础、目标和已知错题，按学习顺序推荐最相关的 1–8 个片段。标题说明具体内容，理由说明为什么适合此人、应关注什么；不要机械罗列目录。anchor 必须是给定的证据编号，不得发明定位。同节的连续 PDF 页可加 endPage 指定结束页，不超过该证据标注的上限。无相关证据可返回空 steps 并说明原因。格式：{"steps":[{"anchor":"a1","title":"主题","reason":"理由"}],"note":"可选提示"}',
  ask: '围绕当前页或视频位置解答，区分原资料与补充知识，注明依据或承认证据不足。引用资料标注证据编号，例如 [a1]。格式：{"answer":"解释"}',
  quiz: '根据当前位置的证据和学习基础，生成 3 道不重复的单选题；4 个互异选项，answer 是从 0 开始的正确选项编号。证据不足时不要硬出题，返回 {"insufficient":"原因"}；否则返回 {"questions":[{"prompt":"题干","options":["A","B","C","D"],"answer":0,"explanation":"解析及资料依据"}]}'
};
const tools = '若证据不足，允许先返回一次 {"lookup":[{"doc":1,"query":"关键词"},{"doc":1,"page":5},{"doc":2,"time":30}]}。最多 3 项，每项选一种：在指定资料内检索、读取 PDF 指定页、查看视频指定秒。doc 是资料列表中的编号。';

// Preserve broad coverage across a course while keeping the actual model input bounded.
// When a SQLite store is attached, fuse cross-material FTS5 + concept-alias recall
// with per-document OCR/media retrieval so acronyms & synonyms also surface candidates.
async function candidates(items, pathOf, query, limit, store = null) {
  const pool = [];
  const seen = new Set();
  const keyOf = (id, hit) => `${id}:${hit.page ?? hit.section ?? hit.start ?? ''}`;

  if (store && query?.trim()) {
    const itemById = new Map(items.map(i => [i.id, i]));
    const { results } = store.searchChunks({ query, materialIds: items.map(i => i.id), limit });
    results.forEach((hit, rank) => {
      const item = itemById.get(hit.materialId);
      if (!item) return;
      const mapped = item.kind === 'pdf'
        ? { page: hit.page, title: hit.headingPath, text: hit.text, score: hit.score, source: 'index' }
        : item.kind === 'video'
          ? {
              start: hit.start, end: hit.end, title: hit.headingPath, text: hit.text, score: hit.score,
              source: item.cues?.length ? 'captions' : item.transcript?.length ? 'asr' : 'frame'
            }
          : { section: hit.section, title: hit.headingPath, text: hit.text, score: hit.score, source: 'markdown' };
      const k = keyOf(item.id, mapped);
      if (!seen.has(k)) {
        seen.add(k);
        pool.push({ item, hit: mapped, rank });
      }
    });
  }

  for (const item of items) {
    const hits = await searchMedia(item, pathOf(item), query, Math.min(24, limit));
    hits.forEach((hit, rank) => {
      const k = keyOf(item.id, hit);
      if (!seen.has(k)) {
        seen.add(k);
        pool.push({ item, hit, rank });
      }
    });
  }
  const order = (a, b) => (b.hit.score || 0) - (a.hit.score || 0) || a.rank - b.rank;
  const best = pool.filter(entry => !entry.rank).sort(order).slice(0, Math.ceil(limit / 2));
  return best.concat(pool.filter(entry => !best.includes(entry)).sort(order)).slice(0, limit);
}

export async function learn(mode, data, { get, pathOf, history, complete, onQuiz,
    image = (item, page, size) => pageImage(pathOf(item), page, size), store = null, learner = null }) {
  const planning = mode === 'plan';
  const goal = words(data.goal, 2000), profile = words(data.profile, 2000), question = words(data.question, 1500);
  const learnerId = words(data.learnerId, 64) || 'default';
  if (planning && !goal) fail(400, '请填写学习目标。');
  if (mode === 'ask' && !question) fail(400, '请输入问题。');
  const selected = data.ids ?? [];
  if (!Array.isArray(selected) || selected.length > 120 || (planning && !selected.length)) fail(400, '请选择 1–120 份资料。');
  const ids = [...new Set(planning ? selected : [data.id, ...selected])];
  const items = ids.map(get), current = items[0];
  const docs = items.map((item, i) => ({ doc: i + 1, name: item.name.slice(0, 100), series: item.series?.slice(0, 60),
    pages: item.pages?.length, duration: item.duration }));
  const memory = data.useHistory === false ? undefined : history.memory(ids);
  const learnerContext = (learner && data.useHistory !== false)
    ? learner.buildPromptContext({ learnerId, goal: goal || question, materialIds: ids })
    : undefined;
  const intro = {
    goal, profile, question, docs, memory,
    ...(learnerContext ? {
      learnerState: {
        summary: learnerContext.summary,
        misconceptions: learnerContext.misconceptions,
        mastered: learnerContext.mastered,
        skippedUnverified: learnerContext.skippedUnverified,
        dueReviews: learnerContext.dueReviews,
        recommendedPrioritySteps: learnerContext.recommendedPrioritySteps
      }
    } : {})
  };
  const blocks = new Map(), anchors = new Map(), sources = [], toolCalls = [];
  let images = 0;
  const textOnly = data.textOnly === true;
  const position = {};
  async function include(item, hit, focused = false) {
    const pdf = item.kind === 'pdf';
    const md = item.kind === 'markdown';
    const { page, start, end, section } = hit;
    const time = (pdf || md) ? null : focused ? start : (start + end) / 2;
    const existing = sources.find(s => s.id === item.id && (pdf ? s.page === page : md ? s.section === section : s.start === start));
    if (existing && (!focused || existing.anchor === 'a1' && !planning)) return;
    let text = words(hit.text, focused ? 7000 : 850);
    if (focused && !text) {
      if (pdf) text = words(await pageText(item, pathOf(item), page), 7000);
      else if (md) {
        const sec = (item.sections ?? []).find(s => s.section === section) ?? item.sections?.[0];
        text = words(sec?.text ?? '', 7000);
      } else {
        text = spokenText(item, time - 35, time + 35, 5000).text;
        if (textOnly) {
          const ocr = await frameText(item, pathOf(item), time);
          if (ocr) text += '\n画面 OCR：' + ocr.slice(0, 2000);
        }
      }
    }
    let bytes;
    // Leave three image slots for model-requested lookups on the second pass.
    if (!md && !textOnly && images < (focused ? 6 : 3) && (focused || !text)) {
      bytes = await (pdf ? image(item, page, focused ? 1400 : 950)
        : frameImage(pathOf(item), item.stream, Math.min(time, Math.max(0, item.duration - 0.25)))).catch(() => null);
    }
    if (!text && !bytes?.length && (!pdf || !hit.title)) return;
    const anchor = existing?.anchor || 'a' + (anchors.size + 1);
    const ref = { id: item.id, name: item.name, kind: item.kind, ...(pdf ? { page } : md ? { section } : { start, end }) };
    if (pdf && planning) {
      const next = item.outline?.find(entry => entry.page > page);
      ref.maxPage = Math.min(item.pages.length, page + 5, next ? next.page - 1 : Infinity);
    }
    anchors.set(anchor, ref);
    const source = { ...ref, anchor, text: text.slice(0, 350), title: words(hit.title, 200) || existing?.title || '' };
    if (existing) Object.assign(existing, source);
    else sources.push(source);
    const label = pdf ? 'PDF 第 ' + page + ' 页'
      : md ? '笔记 ' + (section || '')
        : focused ? `视频当前位置 ${formatTimestampZh(time)} (${time.toFixed(1)} 秒)`
          : `${formatTimestampZh(start)}–${formatTimestampZh(end)} (${start}–${end} 秒)`;
    const evidenceType = (pdf || md) ? ''
      : focused ? (item.cues?.length ? '当前位置字幕/画面' : item.transcript?.length ? '当前位置语音转写/画面' : '当前位置画面')
        : hit.source === 'captions' ? '字幕' : hit.source === 'asr' ? '语音转写' : hit.source === 'frame' ? '画面 OCR' : '画面';
    const parts = [textBlock(anchor + ' | doc ' + (items.indexOf(item) + 1) + ' | ' + label + ' | ' + evidenceType +
      (ref.maxPage ? '结束页上限 ' + ref.maxPage + ' | ' : '') +
      source.title + '：' + (text || '无正文') + (bytes?.length ? '（附图）' : ''))];
    if (bytes?.length) { parts.push(imageBlock(bytes)); images++; }
    blocks.set(anchor, parts);
  }
  async function open(item, { page, time, section }) {
    if (item.kind === 'pdf') {
      if (!Number.isInteger(page) || page < 1 || page > item.pages.length) return false;
      await include(item, { page }, true);
    } else if (item.kind === 'markdown') {
      const sec = (item.sections ?? []).find(s => s.section === section) ?? item.sections?.[0];
      if (!sec) return false;
      await include(item, { section: sec.section, title: sec.headingPath, text: sec.text }, true);
    } else {
      if (!Number.isFinite(time) || time < 0 || time > item.duration + 0.1) return false;
      await include(item, { start: Math.min(item.duration, time), end: Math.min(item.duration, time + 35) }, true);
    }
    return true;
  }

  if (!planning) {
    if (!await open(current, data)) fail(400, '页码、片段或视频时间无效。');
    if (!sources.length) fail(422, '当前位置未读到文字或图像，请补充字幕或使用支持图片的模型。');
    if (current.kind === 'pdf') position.page = data.page;
    else if (current.kind === 'markdown') position.section = sources[0].section;
    else position.time = data.time;
  }
  if (planning || mode === 'ask' || ids.length > 1) {
    // Prioritize source chunks tied to learner misconceptions, missing prerequisites, or due reviews.
    if (planning && learnerContext?.priorityChunks?.length) {
      const itemById = new Map(items.map(i => [i.id, i]));
      for (const pc of learnerContext.priorityChunks) {
        const item = itemById.get(pc.materialId);
        if (!item) continue;
        const hit = item.kind === 'pdf'
          ? { page: pc.page, title: pc.headingPath, text: pc.snippet }
          : item.kind === 'video'
            ? { start: pc.start, end: pc.end, title: pc.headingPath, text: pc.snippet, source: 'captions' }
            : { section: pc.section, title: pc.headingPath, text: pc.snippet };
        await include(item, hit);
      }
    }
    const hits = await candidates(items, pathOf, question || goal, planning ? 28 : 5, store);
    for (const { item, hit } of hits) await include(item, hit);
  }
  if (!sources.length) fail(422, '尚未获得可用的定位证据。请等待索引、补充字幕或启用图像输入。');

  const components = mode === 'ask' && !textOnly && data.components !== false;
  let validateReason = '';
  const validate = mode === 'plan' ? value => checkPlan(value, anchors)
    : mode === 'quiz' ? value => checkQuiz(value) ?? (words(value?.insufficient, 600) ? { insufficient: words(value.insufficient, 600) } : null)
      : value => {
          const answer = words(value?.answer, 8000);
          // 只要模型给了 answer，任何组件问题都只降级不整体失败
          if (!answer) {
            validateReason = Array.isArray(value?.blocks) || value?.answer !== undefined
              ? '模型未输出有效的 answer 正文（组件无法替代 answer，请重试或换个问法）'
              : '模型未按约定输出 answer 字段';
            return null;
          }
          const record = { answer };
          if (components) {
            try {
              const answerHtml = mathTextToHtml(answer);
              if (answerHtml) record.answerHtml = answerHtml;
              const blocks = checkBlocks(value, anchors, message => console.warn('[ask 组件] ' + message));
              if (blocks) record.blocks = blocks;
            } catch (error) {
              // 组件管线任何意外异常只影响组件，answer 纯文本始终存活
              console.warn('[ask 组件] 组件管线异常，已降级为纯文本：', error.message);
            }
          }
          return record;
        };
  function request(allowTools) {
    const parts = [textBlock(JSON.stringify(intro)), ...[...blocks.values()].flat()];
    const instruction = tasks[mode] + '视频无字幕且无语音转写时只依据画面或画面 OCR，不推测讲解；有语音转写或字幕时可引用具体时间点（如第 X 分 Y 秒）。目录标题不是正文。过往记录只用于调整难度，不作为资料事实。' +
      (planning ? '' : 'a1 是当前位置，其余为检索补充。') + (allowTools ? tools : '根据已有材料直接作答。') + (components ? blocksInstruction : '');
    return Promise.resolve(complete(instruction, images ? parts : parts.map(part => part.text).join('\n'),
        value => allowTools && Array.isArray(value?.lookup) && value.lookup.length ? { lookup: value.lookup.slice(0, 3) } : validate(value),
        { maxTokens: components ? 16000 : 3200 }))
      .catch(error => {
        if (validateReason) fail(error.status ?? 502, validateReason);
        throw error;
      });
  }
  let result = await request(true);
  if (result.lookup) {
    for (const call of result.lookup) {
      if (!Number.isInteger(call?.doc)) continue;
      const item = items[call.doc - 1];
      if (!item) continue;
      const query = words(call.query, 160);
      if (query) {
        const hits = await searchMedia(item, pathOf(item), query, 3);
        for (const hit of hits) await include(item, hit);
        toolCalls.push({ name: item.name, query });
      } else if (await open(item, call)) {
        toolCalls.push({ name: item.name, ...(item.kind === 'pdf' ? { page: call.page } : { time: call.time }) });
      }
    }
    result = await request(false);
  }
  if (mode === 'ask' && Array.isArray(result.blocks)) {
    const index = result.blocks.findIndex(block => block.kind === 'quiz');
    if (index >= 0) {
      const embedded = await history.add('quizzes', { name: current.name, ...position, questions: result.blocks[index].questions });
      result.blocks[index] = { kind: 'quiz', quizId: embedded.uuid, count: embedded.questions.length };
      result.embeddedQuiz = embedded;
    }
  }
  if (mode === 'quiz' && onQuiz) return result.insufficient ? result : onQuiz(result.questions);
  if (result.insufficient) fail(422, result.insufficient);
  const record = {
    ...result, goal, profile, toolCalls,
    ...(learnerContext ? {
      adaptiveGuidance: {
        learnerId,
        misconceptions: learnerContext.misconceptions,
        mastered: learnerContext.mastered,
        recommendedPrioritySteps: learnerContext.recommendedPrioritySteps
      }
    } : {}),
    ...(planning ? { ids } : { id: current.id, name: current.name, ...position, question, sources })
  };
  return history.add({ plan: 'plans', ask: 'questions', quiz: 'quizzes' }[mode], record);
}
