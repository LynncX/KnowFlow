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
import { inspect, parseCaptions, pageImage, pageGeometry, startIndex, stopIndex, indexStatus, segments, searchMedia } from './media.mjs';
import { readPageObjects } from './mineru.mjs';
import { configuredAI, createAI, words } from './ai.mjs';
import { openHistory } from './history.mjs';
import { learn } from './learning.mjs';
import { defaultSkill, suggestions } from './skills.mjs';
import { learnerId, openPractice } from './practice.mjs';
import { createPageCache } from './page-cache.mjs';
import { generateQuestions } from './custom-questions.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const types = { '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4' };
const maxUpload = 4 * 1024 ** 3;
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

export async function makeServer({ directory = join(root, '.knowflow'), complete = configuredAI(process.env),
    aiEnabled = Boolean(complete), now = Date.now, renderPage = pageImage, pageCacheBytes } = {}) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const presets = new Map();
  const file = await readFile(join(directory, 'providers.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '{}';
  });
  let providers;
  try { providers = JSON.parse(file); }
  catch { throw new Error('providers.json 格式错误。'); }
  for (const [name, config] of Object.entries(providers)) {
    presets.set(name, { model: config.model, run: createAI(config) });
  }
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
  const history = await openHistory(directory);
  for (const item of library.values()) startIndex(item, pathOf(item));
  const suggested = new WeakMap();
  function summary(item) {
    const { id, name, kind, pages, duration, cues, outline, series } = item;
    const status = indexStatus(item);
    if (pages && !suggested.has(item)) suggested.set(item, suggestions(pages));
    const skillPages = suggested.get(item);
    return { id, name, kind, pages: pages?.length, duration, captions: cues?.length ?? 0, series, outline,
      enhanced: Boolean(pages && /^[a-f0-9]{64}$/.test(item.sha256 ?? '') &&
        existsSync(join(directory, 'mineru', item.sha256))),
      suggestedPages: skillPages?.[defaultSkill], skillPages, indexStatus: status,
      hasText: Boolean(pages?.some(Boolean) || cues?.length || status.done) };
  }
  const get = id => library.get(id) ?? fail(404, '资料不存在或已删除。');
  async function save(item) {
    const target = join(directory, item.id, 'meta.json');
    await writeFile(target + '.tmp', JSON.stringify(item), { mode: 0o600 });
    await rename(target + '.tmp', target);
    library.set(item.id, item);
  }
  function model(provider) {
    if (provider?.preset !== undefined) {
      return presets.get(provider.preset)?.run ?? fail(400, '模型预设不存在，请刷新页面。');
    }
    if (provider !== undefined) return createAI(provider);
    if (aiEnabled && complete) return complete;
    fail(503, '请展开模型设置，配置服务地址和模型。');
  }

  async function generate(draft, { provider, textOnly }) {
    if (generating || writing) fail(409, '另一个任务正在运行，请稍后重试。');
    generating = true;
    try {
      return await generateQuestions({ ...draft, item: get(draft.source.id), image: pages.get,
        pathOf, complete: model(provider), textOnly: textOnly === true });
    } finally { generating = false; }
  }

  const server = createServer({ requestTimeout: 300_000 }, async (req, res) => {
    try {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
      if (new URL(req.url, 'http://127.0.0.1').pathname === '/sandbox') {
        // html 块沙箱宿主：允许自包含内联脚本，仍禁一切外部加载
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:");
      }
      if (!/^127\.0\.0\.1:\d+$/.test(req.headers.host ?? '') ||
          (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) ||
          req.headers['sec-fetch-site'] === 'cross-site') fail(403, '只接受同源本机请求。');
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname, method = req.method;
      const assets = {
        '/': ['learn.html', 'text/html'],
        '/learn.js': ['learn.js', 'text/javascript'],
        '/skill-reminders.js': ['skill-reminders.js', 'text/javascript'],
        '/learn.css': ['learn.css', 'text/css'],
        '/demo': ['demo.html', 'text/html'],
        '/demo.css': ['demo.css', 'text/css'],
        '/demo.js': ['demo.js', 'text/javascript'],
        '/page-text.js': ['page-text.js', 'text/javascript'],
        '/mark.svg': ['mark.svg', 'image/svg+xml'],
        '/classic': ['index.html', 'text/html'],
        '/selection-sort.pdf': ['selection-sort.pdf', 'application/pdf'],
        '/practice.js': ['practice.js', 'text/javascript'],
        '/history.js': ['history.js', 'text/javascript'],
        '/app.js': ['app.js', 'text/javascript'],
        '/style.css': ['style.css', 'text/css'],
        '/vendor/katex/katex.min.css': ['vendor/katex/katex.min.css', 'text/css'],
        '/vendor/katex/katex.min.js': ['vendor/katex/katex.min.js', 'text/javascript'],
        '/vendor/mermaid/mermaid.min.js': ['vendor/mermaid/mermaid.min.js', 'text/javascript'],
        '/vendor/marked/marked.min.js': ['vendor/marked/marked.min.js', 'text/javascript'],
        '/vendor/dompurify/purify.min.js': ['vendor/dompurify/purify.min.js', 'text/javascript'],
        '/sandbox': ['sandbox.html', 'text/html']
      };
      const font = /^\/vendor\/katex\/fonts\/[\w.-]+\.woff2$/.exec(p);
      if (font && (method === 'GET' || method === 'HEAD')) {
        return await serveFile(req, res, join(root, 'public', font[0]), 'font/woff2');
      }
      if ((method === 'GET' || method === 'HEAD') && Object.hasOwn(assets, p)) {
        const [file, type] = assets[p];
        return await serveFile(req, res, join(root, 'public', file), type.startsWith('text/') ? type + '; charset=utf-8' : type);
      }
      const session = /^\/api\/practice\/([^/]+)$/.exec(p);
      if (method === 'GET' && (p === '/api/practice' || p === '/api/reviews' || session)) {
        const query = url.searchParams, learner = query.get('learner') ?? 'me';
        const skill = query.get('skill') ?? undefined;
        if (p === '/api/reviews') return json(res, 200, practice.reviews(learner, skill));
        if (session) return json(res, 200, practice.detail(learner, session[1]));
        const view = query.get('view');
        if (view === 'summary') {
          return json(res, 200, practice.summary(learner, {
            limit: Number(query.get('limit') ?? 30), cursor: query.get('cursor'),
            includeDetail: query.get('includeDetail') !== '0', skill
          }));
        }
        if (view === 'bindings') return json(res, 200, practice.bindings(learner, query.get('source'), skill));
        return json(res, 200, practice.overview(learner));
      }
      if (method === 'POST' && ['/api/practice', '/api/attempts', '/api/retests', '/api/topics'].includes(p)) {
        const data = await body(req, 24_000);
        if (writing) fail(409, '资料正在更新，请稍后重试。');
        if (p === '/api/attempts') return json(res, 200, practice.submit(data));
        if (p === '/api/topics') {
          const draft = practice.prepareTopic(get(data.id), data);
          const questions = await generate(draft, data);
          return json(res, 201, practice.saveTopic(draft, questions));
        }
        if (p === '/api/retests') {
          // Existing sessions and built-in variants require no model call.
          const result = practice.retest(data);
          if (!result.generate) return json(res, 200, result);
          const questions = await generate(result.generate, data);
          return json(res, 200, practice.retest(data, questions));
        }
        return json(res, 201, practice.startSort(get(data.id), data));
      }
      if (method === 'GET' && p === '/api/library') return json(res, 200, {
        aiEnabled, presets: [...presets].map(([name, { model }]) => ({ name, model })),
        items: [...library.values()].map(summary)
      });
      if (method === 'GET' && p === '/api/history') return json(res, 200, history.all());
      if (method === 'POST' && p === '/api/attempt') return json(res, 200, await history.attempt(await body(req)));
      const match = /^\/api\/media\/([\da-f-]{36})(?:\/(file|page|text|objects|captions|search))?$/.exec(p);
      if (match && (method === 'GET' || method === 'HEAD') && match[2] === 'file') {
        const item = get(match[1]);
        return await serveFile(req, res, pathOf(item), types[item.ext]);
      }
      const asset = /^\/api\/media\/([\da-f-]{36})\/mineru\/([\w.-]+\.jpe?g)$/.exec(p);
      if (asset && method === 'GET') {
        const item = get(asset[1]);
        if (!/^[a-f0-9]{64}$/.test(item.sha256 ?? '')) fail(404, '该资料没有增强层。');
        const file = join(directory, 'mineru', item.sha256, 'assets', asset[2]);
        const bytes = await readFile(file).catch(error => {
          if (error.code !== 'ENOENT') throw error;
          fail(404, '增强层裁剪图不存在。');
        });
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
        return res.end(bytes);
      }
      if (match && method === 'GET' && match[2] === 'search') {
        const item = get(match[1]);
        const query = words(url.searchParams.get('q'), 500);
        const limit = Math.max(1, Math.min(200, parseInt(url.searchParams.get('limit'), 10) || 20));
        const results = !query && item.kind === 'video' ? segments(item)
          : await searchMedia(item, pathOf(item), query, limit);
        return json(res, 200, { results: query ? results.filter(hit => hit.score > 0) : results });
      }
      if (match && method === 'GET' && match[2] === 'text') {
        const item = get(match[1]), page = Number(url.searchParams.get('n'));
        const geometry = await pageGeometry(item, pathOf(item), page)
          .catch(e => fail(e.status ?? 422, e.message));
        return json(res, 200, geometry);
      }
      if (match && method === 'GET' && match[2] === 'objects') {
        const item = get(match[1]), page = Number(url.searchParams.get('n'));
        const objects = await readPageObjects(directory, item, page)
          .catch(e => fail(e.status ?? 500, e.message));
        return json(res, 200, objects);
      }
      if (match && method === 'GET' && match[2] === 'page') {
        const item = get(match[1]), page = Number(url.searchParams.get('n'));
        const bytes = await pages.get(item, page).catch(e => fail(e.status ?? 422, e.message));
        if (!bytes.length) fail(422, '该页未能生成预览，请重试。');
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
        return res.end(bytes);
      }
      if (method === 'POST' && ['/api/plan', '/api/ask', '/api/quiz'].includes(p)) {
        if (writing || generating) fail(409, '另一个任务正在运行，请稍后重试。');
        generating = true;
        try {
          const data = await body(req, 24_000);
          const run = model(data.provider);
          const gradedQuiz = p === '/api/quiz' && data.learner !== undefined;
          if (gradedQuiz) learnerId(data.learner);
          const result = await learn(p.slice(5), data, {
            get, pathOf, history, complete: run, image: pages.get,
            // Keep submitted practice answers out of the shared workspace history.
            onQuiz: gradedQuiz ? questions => practice.startQuiz(get(data.id), data, questions) : undefined
          });
          return json(res, 200, result);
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
          if (!Object.hasOwn(types, ext)) fail(415, '请选择 PDF、MP4、M4V、MOV 或 WebM 文件。');
          const length = Number(req.headers['content-length']);
          if (!sample && (!Number.isSafeInteger(length) || length < 1 || length > maxUpload)) fail(413, '文件不能为空或超过 4 GiB。');
          const id = randomUUID(), dir = join(directory, id);
          await mkdir(dir, { mode: 0o700 });
          try {
            const item = { id, name, ext, series: words(url.searchParams.get('series'), 200) };
            const path = pathOf(item);
            if (sample) item.sample = true;
            const input = sample ? createReadStream(join(root, 'public', 'selection-sort.pdf')) : req;
            await pipeline(input, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
            Object.assign(item, await inspect(path, ext).catch(e => fail(422, e.message)));
            await save(item);
            startIndex(item, path);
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
          stopIndex(item);
          startIndex(next, pathOf(next));
          return json(res, 200, summary(next));
        }
        // Hide the original before the first asynchronous deletion step.
        stopIndex(item);
        library.delete(item.id);
        pages.invalidate(item.id);
        try {
          await rm(join(directory, item.id), { recursive: true, force: true });
        } catch (error) {
          library.set(item.id, item);
          startIndex(item, pathOf(item));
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
  server.once('close', () => { for (const item of library.values()) stopIndex(item); });
  server.once('close', pages.clear);
  server.once('close', practice.close);
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('用法：node --env-file-if-exists=.env server.mjs\n环境变量：AI_PROTOCOL、AI_BASE_URL、AI_MODEL、AI_API_KEY 或 DEEPSEEK_API_KEY、PORT（默认 8787）。');
  } else {
    const port = Number(process.env.PORT ?? 8787);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是 1–65535 的整数。');
    const server = await makeServer();
    server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? '端口已占用，请设置 PORT 后重试。' : e.message); process.exitCode = 1; });
    server.listen(port, '127.0.0.1', () => console.log(`KnowFlow: http://127.0.0.1:${port}/`));
  }
}
