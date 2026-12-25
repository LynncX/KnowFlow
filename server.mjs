#!/usr/bin/env node
// KnowFlow · 2026-12-08: local prototype for evidence-linked self-study.
// Usage: node --env-file-if-exists=.env server.mjs   (or node server.mjs --help)
import { createServer } from 'node:http';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, rename, readdir, rm, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect, parseCaptions, pageImage, frameImage, videoSegments, transcript } from './media.mjs';
import { deepSeek, words, imageBlock, textBlock, checkPlan, checkQuiz } from './ai.mjs';
import { findSortPages } from './anchors.mjs';
import { learnerId, openPractice } from './practice.mjs';
import { createPageCache } from './page-cache.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const types = { '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm' };
const maxUpload = 512 * 1024 * 1024;
function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function body(req, limit = 12_000) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if ((length += chunk.length) > limit) { req.resume(); fail(413, '输入超出长度限制。'); }
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  fail(400, '请求需要一个有效的 JSON 对象。');
}

async function serveFile(req, res, path, type) {
  const { size } = await stat(path);
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  let range;
  if (req.headers.range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    const start = m?.[1] ? Number(m[1]) : Math.max(0, size - Number(m?.[2]));
    const end = m?.[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
    if (!m || (!m[1] && !m[2]) || start >= size || !(end >= start)) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    range = { start, end };
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    headers['Content-Length'] = end - start + 1;
  } else headers['Content-Length'] = size;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(path, range), res);
}

export async function makeServer({ directory = join(root, '.knowflow'), complete = deepSeek(process.env.DEEPSEEK_API_KEY),
    aiEnabled = Boolean(process.env.DEEPSEEK_API_KEY), now = Date.now,
    renderPage = pageImage, pageCacheBytes } = {}) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const library = new Map();
  let writing = false, generating = false;
  for (const id of await readdir(directory)) {
    if (!/^[\da-f-]{36}$/.test(id)) continue;
    try {
      const item = JSON.parse(await readFile(join(directory, id, 'meta.json'), 'utf8'));
      if (item.id === id && Object.hasOwn(types, item.ext)) library.set(id, item);
    } catch (e) {
      console.warn(`跳过无法读取的资料目录 ${id}（${e.code ?? '无效索引'}）`);
    }
  }
  const pathOf = item => join(directory, item.id, 'source' + item.ext);
  const pages = createPageCache({ pathOf, render: renderPage, maxBytes: pageCacheBytes,
    isCurrent: item => library.get(item.id) === item });
  const practice = openPractice(directory, id => library.has(id) && existsSync(pathOf(library.get(id))), now);
  const summary = ({ id, name, kind, pages, duration, cues }) =>
    ({ id, name, kind, pages: pages?.length, duration, captions: cues?.length ?? 0,
      suggestedPages: pages ? findSortPages(pages) : undefined });
  const get = id => library.get(id) ?? fail(404, '资料不存在或已删除。');
  async function save(item) {
    const target = join(directory, item.id, 'meta.json');
    await writeFile(target + '.tmp', JSON.stringify(item), { mode: 0o600 });
    await rename(target + '.tmp', target);
    library.set(item.id, item);
  }
  async function plan(data) {
    const goal = words(data.goal, 2000);
    if (!goal) fail(400, '请填写学习目标。');
    if (!Array.isArray(data.ids) || !data.ids.length || data.ids.length > 6) fail(400, '请选择 1–6 份资料。');
    const items = [...new Set(data.ids)].map(get);
    if (items.reduce((n, item) => n + (item.pages?.length ?? 0), 0) > 400) {
      fail(400, '单次路径规划最多分析 400 页 PDF，请减少所选资料。');
    }
    const blocks = [textBlock(JSON.stringify({ goal, profile: words(data.profile, 2000) }))];
    const anchors = new Map();
    let images = 0;
    const imageCount = items.reduce((n, item) => n + (item.kind === 'pdf'
      ? item.pages.filter(text => !text).length : videoSegments(item.duration).length), 0);
    if (imageCount > 36) fail(400, '扫描页和视频抽帧合计超过 36 张；请减少资料或拆分扫描 PDF。');
    async function addImage(promise) {
      const bytes = await promise;
      if (bytes.length) { blocks.push(imageBlock(bytes)); images++; }
      return bytes.length;
    }
    for (const item of items) {
      const before = anchors.size;
      blocks.push(textBlock(`资料：${item.name}；类型：${item.kind}`));
      if (item.kind === 'pdf') {
        for (const [i, text] of item.pages.entries()) {
          const page = i + 1, anchor = `a${anchors.size + 1}`;
          blocks.push(textBlock(`${anchor} | PDF 第 ${page} 页：${text.replace(/\s+/g, ' ').slice(0, 1200)}`));
          if (!text && !await addImage(pages.get(item, page, 950))) {
            blocks.pop();
            continue;
          }
          anchors.set(anchor, { id: item.id, name: item.name, kind: item.kind, page });
        }
      } else {
        for (const { start, end } of videoSegments(item.duration)) {
          const anchor = `a${anchors.size + 1}`, time = start + (end - start) / 2;
          const captions = transcript(item.cues, start, end, 2000);
          blocks.push(textBlock(`${anchor} | ${start}–${end} 秒；下一张图为 ${time} 秒抽帧；字幕：${captions || '无'}`));
          const img = await addImage(frameImage(pathOf(item), item.stream, time));
          if (!img && !captions) {
            blocks.pop();
            continue;
          }
          anchors.set(anchor, { id: item.id, name: item.name, kind: item.kind, start, end });
        }
      }
      if (before === anchors.size) fail(422, `无法提取《${item.name}》的学习证据。`);
    }
    // Keep text-only requests simple for API compatibility.
    return complete('根据基础和目标，仅按学习顺序推荐最相关的 1–8 个片段，每个理由说明为什么适合此人、应关注什么。anchor 必须是给定 ID。视频无字幕则只依据画面，不推测讲解；证据不足或无相关资料可返回空 steps 并在 note 说明缺什么。格式：{"steps":[{"anchor":"a1","title":"主题","reason":"理由"}],"note":"可选提示"}',
      images ? blocks : blocks.map(b => b.text).join('\n'), value => checkPlan(value, anchors));
  }
  async function tutor(data, quiz) {
    const item = get(data.id);
    if (quiz) learnerId(data.learner);
    const question = words(data.question, 1500);
    if (!quiz && !question) fail(400, '请输入问题。');
    let evidence, image;
    if (item.kind === 'pdf') {
      if (!Number.isInteger(data.page) || data.page < 1 || data.page > item.pages.length) fail(400, '页码无效。');
      evidence = `PDF 第 ${data.page} 页：\n${item.pages[data.page - 1]}`;
      image = await pages.get(item, data.page);
    } else {
      if (!Number.isFinite(data.time) || data.time < 0 || data.time > item.duration + 0.1) fail(400, '视频时间无效。');
      const time = Math.min(data.time, item.duration);
      const cueText = transcript(item.cues, time - 35, time + 35, 7000);
      evidence = `视频当前位置 ${time.toFixed(1)} 秒，前后各 35 秒的字幕：${cueText || '无。只能依据当前画面，不推测讲解。'}`;
      image = await frameImage(pathOf(item), item.stream, Math.min(time, Math.max(0, item.duration - 0.25)));
      if (!image.length && !cueText) fail(422, '无法读取当前位置的画面；请将进度稍往前移。');
    }
    const input = JSON.stringify({ name: item.name, profile: words(data.profile, 2000),
      goal: words(data.goal, 2000), evidence, question });
    const result = await complete(quiz
      ? '根据当前证据和学习基础，生成 3 道不重复的单选题；4 个互异选项，answer 是从 0 开始的正确选项编号。证据不足时不要硬出题，返回 {"insufficient":"原因"}；否则返回 {"questions":[{"prompt":"题干","options":["A","B","C","D"],"answer":0,"explanation":"解析及资料依据"}]}'
      : '围绕当前页或视频位置解答，区分原资料与补充知识，注明依据或承认证据不足。格式：{"answer":"解释"}',
      image.length ? [textBlock(input), imageBlock(image)] : input,
      quiz ? v => checkQuiz(v) ?? (words(v?.insufficient, 600) ? { insufficient: words(v.insufficient, 600) } : null)
        : v => words(v?.answer, 8000) ? { answer: words(v.answer, 8000) } : null);
    return quiz && result.questions ? practice.startQuiz(item, data, result.questions) : result;
  }

  const server = createServer({ requestTimeout: 300_000 }, async (req, res) => {
    try {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
      if (!/^127\.0\.0\.1:\d+$/.test(req.headers.host ?? '') ||
          (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) ||
          req.headers['sec-fetch-site'] === 'cross-site') fail(403, '只接受同源本机请求。');
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname, method = req.method;
      const assets = {
        '/': ['demo.html', 'text/html'],
        '/demo.css': ['demo.css', 'text/css'],
        '/demo.js': ['demo.js', 'text/javascript'],
        '/mark.svg': ['mark.svg', 'image/svg+xml'],
        '/classic': ['index.html', 'text/html'],
        '/selection-sort.pdf': ['selection-sort.pdf', 'application/pdf'],
        '/practice.js': ['practice.js', 'text/javascript'],
        '/history.js': ['history.js', 'text/javascript'],
        '/app.js': ['app.js', 'text/javascript'],
        '/style.css': ['style.css', 'text/css']
      };
      if ((method === 'GET' || method === 'HEAD') && Object.hasOwn(assets, p)) {
        const [file, type] = assets[p];
        return await serveFile(req, res, join(root, 'public', file), type.startsWith('text/') ? type + '; charset=utf-8' : type);
      }
      if (method === 'GET' && p === '/api/library') return json(res, 200, { aiEnabled, items: [...library.values()].map(summary) });
      const session = /^\/api\/practice\/([^/]+)$/.exec(p);
      if (method === 'GET' && (p === '/api/practice' || p === '/api/reviews' || session)) {
        const query = url.searchParams, learner = query.get('learner') ?? 'me';
        if (p === '/api/reviews') return json(res, 200, practice.reviews(learner));
        if (session) return json(res, 200, practice.detail(learner, session[1]));
        const view = query.get('view');
        if (view === 'summary') {
          return json(res, 200, practice.summary(learner, {
            limit: Number(query.get('limit') ?? 30), cursor: query.get('cursor'),
            includeDetail: query.get('includeDetail') !== '0'
          }));
        }
        if (view === 'bindings') return json(res, 200, practice.bindings(learner, query.get('source')));
        return json(res, 200, practice.overview(learner));
      }
      if (method === 'POST' && ['/api/practice', '/api/attempts', '/api/retests'].includes(p)) {
        const data = await body(req);
        if (writing) fail(409, '资料正在更新，请稍后重试。');
        if (p === '/api/attempts') return json(res, 200, practice.submit(data));
        if (p === '/api/retests') return json(res, 200, practice.retest(data));
        return json(res, 201, practice.startSort(get(data.id), data));
      }
      const match = /^\/api\/media\/([\da-f-]{36})(?:\/(file|page|captions))?$/.exec(p);
      if (match && (method === 'GET' || method === 'HEAD') && match[2] === 'file') {
        const item = get(match[1]);
        return await serveFile(req, res, pathOf(item), types[item.ext]);
      }
      if (match && method === 'GET' && match[2] === 'page') {
        const item = get(match[1]), page = Number(url.searchParams.get('n'));
        const bytes = await pages.get(item, page).catch(e => fail(e.status ?? 422, e.message));
        if (!bytes.length) fail(422, '该页未能生成预览，请重试。');
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
        return res.end(bytes);
      }
      if (method === 'POST' && ['/api/plan', '/api/ask', '/api/quiz'].includes(p)) {
        if (!aiEnabled) fail(503, '未配置 DEEPSEEK_API_KEY；导入和预览仍可使用。');
        if (writing || generating) fail(409, '另一个任务正在运行，请稍后重试。');
        generating = true;
        try {
          const data = await body(req);
          return json(res, 200, p === '/api/plan' ? await plan(data) : await tutor(data, p === '/api/quiz'));
        } finally { generating = false; }
      }
      const sample = method === 'POST' && p === '/api/media/sample';
      const upload = sample || (method === 'POST' && p === '/api/media');
      const caption = match && method === 'POST' && match[2] === 'captions';
      const remove = match && method === 'DELETE' && !match[2];
      if (!(upload || caption || remove)) fail(404, '页面或接口不存在。');
      if (writing || generating) fail(409, '另一个任务正在运行，请稍后重试。');
      writing = true;
      try {
        if (upload) {
          if (sample) {
            req.resume();
            const existing = [...library.values()].find(item => item.sample && existsSync(pathOf(item)));
            if (existing) return json(res, 200, summary(existing));
          }
          const name = sample ? '简单选择排序.pdf' : words(url.searchParams.get('name'), 240);
          const ext = extname(name).toLowerCase();
          if (!Object.hasOwn(types, ext)) fail(415, '请选择 PDF、MP4 或 WebM 文件。');
          const length = Number(req.headers['content-length']);
          if (!sample && (!Number.isSafeInteger(length) || length < 1 || length > maxUpload)) fail(413, '文件不能为空或超过 512 MiB。');
          const id = randomUUID(), dir = join(directory, id);
          await mkdir(dir, { mode: 0o700 });
          try {
            const item = { id, name, ext };
            const path = pathOf(item);
            if (sample) item.sample = true;
            const input = sample ? createReadStream(join(root, 'public', 'selection-sort.pdf')) : req;
            await pipeline(input, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
            Object.assign(item, await inspect(path, ext).catch(e => fail(422, e.message)));
            await save(item);
            return json(res, 201, summary(item));
          } catch (e) { await rm(dir, { recursive: true, force: true }); throw e; }
        }
        const item = get(match[1]);
        if (caption) {
          if (item.kind !== 'video') fail(400, '仅视频支持导入字幕。');
          const { text } = await body(req, 2 * 1024 * 1024);
          const cues = parseCaptions(words(text, 1024 * 1024)).filter(c => c.start < item.duration);
          if (!cues.length) fail(422, '未找到与视频时长匹配的字幕；请使用 UTF-8 的 SRT 或 VTT。');
          const next = { ...item, cues };
          await save(next);
          return json(res, 200, summary(next));
        }
        // Hide the original before the first asynchronous deletion step.
        library.delete(item.id);
        pages.invalidate(item.id);
        try {
          await rm(join(directory, item.id), { recursive: true, force: true });
        } catch (error) {
          library.set(item.id, item);
          throw error;
        }
        return json(res, 200, { ok: true });
      } finally { writing = false; }
    } catch (e) {
      if (res.destroyed || res.headersSent) return res.destroy();
      if (!req.complete) { res.setHeader('Connection', 'close'); req.resume(); }
      if (!e.status) console.error(e.code ?? e.message);
      json(res, e.status ?? 500, { error: e.status ? e.message : '处理失败，请检查资料或终端日志。' });
    }
  });
  server.once('close', pages.clear);
  server.once('close', practice.close);
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('用法：node --env-file-if-exists=.env server.mjs\n环境变量：DEEPSEEK_API_KEY、PORT（默认 8787）。');
  } else {
    const port = Number(process.env.PORT ?? 8787);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是 1–65535 的整数。');
    const server = await makeServer();
    server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? '端口已占用，请设置 PORT 后重试。' : e.message); process.exitCode = 1; });
    server.listen(port, '127.0.0.1', () => console.log(`KnowFlow: http://127.0.0.1:${port}/`));
  }
}
