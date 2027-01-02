#!/usr/bin/env node
// KnowFlow · 2026-12-08: local prototype for evidence-linked self-study.
// Usage: node --env-file-if-exists=.env server.mjs   (or node server.mjs --help)
import { createServer } from 'node:http';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect, parseCaptions, pageImage, pageGeometry, startIndex, stopIndex, indexStatus, segments, searchMedia, buildMaterialIndex } from './legacy/media.mjs';
import { readPageObjects } from './legacy/mineru.mjs';
import { configuredAI, createAI, words } from './legacy/ai.mjs';
import { openHistory } from './legacy/history.mjs';
import { learn } from './legacy/learning.mjs';
import { defaultSkill, suggestions } from './legacy/skills.mjs';
import { learnerId, openPractice } from './legacy/practice.mjs';
import { createPageCache } from './legacy/page-cache.mjs';
import { generateQuestions } from './legacy/custom-questions.mjs';
import { KnowFlowStore } from './legacy/db.mjs';
import { LearnerEngine } from './legacy/learner.mjs';
import { SyncEngine, isPrivateHost, listLanAddresses } from './legacy/sync.mjs';
import { generateExperiment } from './legacy/experiment.mjs';
import { asrStatus, createTranscriber, parseTranscriptPayload } from './legacy/asr.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const types = {
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};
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
    aiEnabled = Boolean(complete), now = Date.now, renderPage = pageImage, pageCacheBytes,
    allowLan = process.env.KNOWFLOW_LAN === '1', transcribe = null } = {}) {
  const runTranscribe = typeof transcribe === 'function' ? transcribe : createTranscriber(process.env);
  const asr = asrStatus(process.env, transcribe);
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
  const store = new KnowFlowStore(join(directory, 'knowflow.db'));
  await store.migrateLegacyDirectory(directory, buildMaterialIndex);
  const learner = new LearnerEngine(store);
  const sync = new SyncEngine(store, learner, directory);
  const library = new Map();
  let writing = false, generating = false;
  for (const item of store.listMaterials()) {
    if (Object.hasOwn(types, item.ext)) library.set(item.id, item);
  }
  const pathOf = item => join(directory, item.id, 'source' + item.ext);
  const pages = createPageCache({ pathOf, render: renderPage, maxBytes: pageCacheBytes,
    isCurrent: item => library.get(item.id) === item });
  const practice = openPractice(directory, id => library.has(id) && existsSync(pathOf(library.get(id))), now);
  const history = await openHistory(directory);
  const syncIndexed = (item, ocrMap) => {
    if (!library.has(item.id)) return;
    const { chunks, outline } = buildMaterialIndex(item, ocrMap);
    const saved = store.saveMaterial({ ...item, outline }, chunks);
    item.outline = saved.outline;
    item.chunkCount = chunks.length;
  };
  for (const item of library.values()) startIndex(item, pathOf(item), { onIndexed: syncIndexed });
  const suggested = new WeakMap();
  function summary(item) {
    const { id, name, kind, pages, duration, cues, transcript, transcriptMeta, sections, outline, series, sha256, chunkCount } = item;
    const status = indexStatus(item);
    if (pages && !suggested.has(item)) suggested.set(item, suggestions(pages));
    const skillPages = suggested.get(item);
    return {
      id, name, kind,
      pages: pages?.length,
      duration,
      captions: cues?.length ?? 0,
      transcript: transcript?.length ?? 0,
      transcriptMeta: transcriptMeta || undefined,
      sections: sections?.length,
      chunks: chunkCount,
      series: series ?? '',
      sha256: sha256 || undefined,
      outline,
      enhanced: Boolean(pages && /^[a-f0-9]{64}$/.test(item.sha256 ?? '') &&
        existsSync(join(directory, 'mineru', item.sha256))),
      suggestedPages: skillPages?.[defaultSkill],
      skillPages,
      indexStatus: status,
      hasText: Boolean(pages?.some(Boolean) || cues?.length || transcript?.length || sections?.length || status.done)
    };
  }
  const get = id => library.get(id) ?? fail(404, '资料不存在或已删除。');
  async function save(item) {
    const { chunks, outline } = buildMaterialIndex(item);
    const nextItem = { ...item, outline, chunkCount: chunks.length };
    store.saveMaterial(nextItem, chunks);
    library.set(nextItem.id, nextItem);
    return nextItem;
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
      const host = req.headers.host ?? '';
      const remoteAddr = req.socket?.remoteAddress ?? '';
      const isLoopbackClient = remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1';
      const hostAllowed = allowLan ? isPrivateHost(host) : /^127\.0\.0\.1:\d+$/.test(host);
      if (!hostAllowed ||
          (req.headers.origin && req.headers.origin !== `http://${host}`) ||
          req.headers['sec-fetch-site'] === 'cross-site') fail(403, '只接受同源本机或已授权局域网请求。');
      const url = new URL(req.url, `http://${host || '127.0.0.1'}`);
      const p = url.pathname, method = req.method;
      const pairedDevice = sync.authenticateToken(req.headers.authorization);
      const assets = {
        '/': ['learn.html', 'text/html'],
        '/learn.js': ['learn.js', 'text/javascript'],
        '/knowledge-hub.js': ['knowledge-hub.js', 'text/javascript'],
        '/skill-reminders.js': ['skill-reminders.js', 'text/javascript'],
        '/learn.css': ['learn.css', 'text/css'],
        '/mobile': ['mobile.html', 'text/html'],
        '/mobile.js': ['mobile.js', 'text/javascript'],
        '/mobile.css': ['mobile.css', 'text/css'],
        '/manifest.json': ['manifest.json', 'application/manifest+json'],
        '/demo': ['demo.html', 'text/html'],
        '/demo.css': ['demo.css', 'text/css'],
        '/demo.js': ['demo.js', 'text/javascript'],
        '/page-text.js': ['page-text.js', 'text/javascript'],
        '/experiment.mjs': ['experiment.mjs', 'text/javascript'],
        '/root-locus.mjs': ['root-locus.mjs', 'text/javascript'],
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
      // Enforce Bearer device token for non-loopback LAN API calls (except pairing completion).
      if (p.startsWith('/api/') && !isLoopbackClient && p !== '/api/sync/pair/complete') {
        if (!allowLan) fail(403, '当前未开启局域网协同模式。');
        if (!pairedDevice) fail(401, '移动设备未配对或令牌无效，请先使用 6 位配对码绑定。');
      }
      if (method === 'POST' && p === '/api/sync/pair/start') {
        if (!isLoopbackClient) fail(403, '仅桌面端本机可生成配对码。');
        return json(res, 200, { ...sync.startPairing(now()), allowLan });
      }
      if (method === 'POST' && p === '/api/sync/pair/complete') {
        const data = await body(req);
        try {
          return json(res, 200, sync.completePairing({
            code: data.code,
            deviceName: words(data.deviceName, 60),
            platform: words(data.platform, 20) || 'android',
            now: now()
          }));
        } catch (e) { fail(400, e.message); }
      }
      if (method === 'GET' && p === '/api/sync/devices') {
        return json(res, 200, { allowLan, addresses: listLanAddresses(), devices: sync.listDevices() });
      }
      const devMatch = /^\/api\/sync\/devices\/(dev_[\da-f-]+)$/.exec(p);
      if (devMatch && method === 'DELETE') {
        if (!isLoopbackClient) fail(403, '仅桌面端本机可撤销已配对设备。');
        return json(res, 200, sync.revokeDevice(devMatch[1]));
      }
      if (method === 'GET' && p === '/api/sync/pull') {
        const lid = words(url.searchParams.get('learnerId'), 64) || 'me';
        const since = Number(url.searchParams.get('since') || 0);
        return json(res, 200, sync.pullBundle({ learnerId: lid, device: pairedDevice, since, now: now() }));
      }
      if (method === 'POST' && p === '/api/sync/push') {
        const data = await body(req, 2 * 1024 * 1024);
        const lid = words(data.learnerId, 64) || 'me';
        try {
          return json(res, 200, sync.pushOperations({
            learnerId: lid,
            device: pairedDevice,
            operations: data.operations ?? [],
            now: now()
          }));
        } catch (e) { fail(400, e.message); }
      }
      if (method === 'GET' && p === '/api/sync/handoff') {
        const lid = words(url.searchParams.get('learnerId'), 64) || 'me';
        return json(res, 200, { handoff: sync.getHandoff(lid) });
      }
      if (method === 'POST' && p === '/api/sync/handoff') {
        const data = await body(req);
        try {
          return json(res, 200, {
            handoff: sync.updateHandoff({
              learnerId: words(data.learnerId, 64) || 'me',
              materialId: words(data.materialId, 64),
              locator: data.locator ?? {},
              deviceId: pairedDevice?.id ?? (words(data.deviceId, 64) || 'desktop'),
              deviceName: pairedDevice?.deviceName ?? (words(data.deviceName, 60) || '桌面端'),
              updatedAt: Number.isFinite(Number(data.updatedAt)) ? Number(data.updatedAt) : now()
            })
          });
        } catch (e) { fail(400, e.message); }
      }
      if (method === 'POST' && p === '/api/sync/capture') {
        const data = await body(req, 15 * 1024 * 1024);
        try {
          const captured = await sync.captureClassroomNote({
            learnerId: words(data.learnerId, 64) || 'me',
            title: words(data.title, 100),
            noteText: words(data.noteText, 20_000),
            series: words(data.series, 120) || '移动现场采集',
            imageBase64: typeof data.imageBase64 === 'string' ? data.imageBase64 : '',
            deviceId: pairedDevice?.id ?? (words(data.deviceId, 64) || 'mobile'),
            onMaterialSaved: saved => {
              library.set(saved.id, saved);
              startIndex(saved, pathOf(saved), { onIndexed: syncIndexed });
            },
            now: now()
          });
          return json(res, 201, captured);
        } catch (e) { fail(400, e.message); }
      }
      const capImgMatch = /^\/api\/sync\/capture\/(cap_[\da-f-]+)\/image$/.exec(p);
      if (capImgMatch && (method === 'GET' || method === 'HEAD')) {
        const imgPath = sync.getCaptureImage(capImgMatch[1]);
        if (!imgPath || !existsSync(imgPath)) fail(404, '采集图片不存在。');
        const mime = imgPath.endsWith('.png') ? 'image/png' : imgPath.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
        return await serveFile(req, res, imgPath, mime);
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
      if (method === 'GET' && p === '/api/library') {
        const series = words(url.searchParams.get('series') || url.searchParams.get('course'), 200);
        const list = [...library.values()].filter(i => !series || i.series === series);
        return json(res, 200, {
          aiEnabled, asrEnabled: asr.configured, asrMode: asr.mode,
          presets: [...presets].map(([name, { model }]) => ({ name, model })),
          items: list.map(summary)
        });
      }
      if (method === 'GET' && p === '/api/search') {
        const q = words(url.searchParams.get('q'), 500);
        if (!q) fail(400, '请输入搜索关键词。');
        const rawIds = url.searchParams.get('ids');
        const materialIds = rawIds ? rawIds.split(',').map(s => s.trim()).filter(Boolean) : null;
        const series = words(url.searchParams.get('series') || url.searchParams.get('course'), 200);
        const limit = Math.max(1, Math.min(50, parseInt(url.searchParams.get('limit'), 10) || 12));
        return json(res, 200, store.searchChunks({ query: q, materialIds, series, limit }));
      }
      if (method === 'GET' && p === '/api/concepts') {
        const series = words(url.searchParams.get('series') || url.searchParams.get('course'), 200);
        const materialId = words(url.searchParams.get('materialId'), 64);
        const limit = Math.max(1, Math.min(200, parseInt(url.searchParams.get('limit'), 10) || 50));
        return json(res, 200, { concepts: store.listConcepts({ series, materialId, limit }) });
      }
      if (method === 'POST' && p === '/api/concepts/alias') {
        const data = await body(req);
        const canonicalName = words(data.canonicalName, 60);
        const alias = words(data.alias, 60);
        if (!canonicalName) fail(400, '请提供规范概念名称 canonicalName。');
        try { return json(res, 200, store.registerAlias({ canonicalName, alias })); }
        catch (e) { fail(400, e.message); }
      }
      if (method === 'POST' && p === '/api/concepts/prerequisite') {
        const data = await body(req);
        const conceptName = words(data.conceptName, 60);
        const prerequisiteName = words(data.prerequisiteName, 60);
        if (!conceptName || !prerequisiteName) fail(400, '请提供 conceptName 和 prerequisiteName。');
        try {
          return json(res, 200, learner.addPrerequisite({
            conceptName, prerequisiteName, weight: data.weight, source: words(data.source, 20) || 'EXTRACTED'
          }));
        } catch (e) { fail(400, e.message); }
      }
      if (method === 'GET' && p === '/api/learner/state') {
        const learnerId = words(url.searchParams.get('learnerId'), 64) || 'default';
        const series = words(url.searchParams.get('series') || url.searchParams.get('course'), 200);
        const rawNow = url.searchParams.get('now');
        const now = rawNow && Number.isFinite(Number(rawNow)) ? Number(rawNow) : Date.now();
        return json(res, 200, learner.getLearnerState({ learnerId, series, now }));
      }
      if (method === 'GET' && p === '/api/learner/events') {
        const learnerId = words(url.searchParams.get('learnerId'), 64) || 'default';
        const limit = Math.max(1, Math.min(200, parseInt(url.searchParams.get('limit'), 10) || 50));
        return json(res, 200, { learnerId, events: learner.stmt.listEvents.all(learnerId, limit) });
      }
      if (method === 'POST' && p === '/api/learner/events') {
        const data = await body(req, 32_000);
        try {
          const now = Number.isFinite(Number(data.now)) ? Number(data.now) : Date.now();
          return json(res, 200, learner.recordEvent({
            learnerId: words(data.learnerId, 64) || 'default',
            eventType: words(data.eventType, 24),
            materialId: words(data.materialId, 64) || null,
            chunkId: words(data.chunkId, 96) || null,
            conceptId: words(data.conceptId, 64) || null,
            conceptName: words(data.conceptName, 60) || null,
            page: Number.isInteger(data.page) ? data.page : null,
            time: Number.isFinite(data.time) ? data.time : null,
            section: words(data.section, 64) || null,
            rating: Number.isInteger(data.rating) ? data.rating : null,
            correct: typeof data.correct === 'boolean' ? data.correct : null,
            usedHint: Boolean(data.usedHint),
            misconception: words(data.misconception, 500),
            evidence: words(data.evidence, 500),
            card: data.card ?? null,
            payload: data.payload ?? {},
            now
          }));
        } catch (e) { fail(400, e.message); }
      }
      const memMatch = /^\/api\/learner\/memory\/([^/]+)$/.exec(p);
      if (memMatch && method === 'POST') {
        const data = await body(req);
        try {
          return json(res, 200, learner.overrideMemory({
            learnerId: words(data.learnerId, 64) || 'default',
            conceptId: decodeURIComponent(memMatch[1]),
            userNote: data.userNote,
            excludeFromRecommendation: data.excludeFromRecommendation,
            status: data.status ? words(data.status, 24) : undefined,
            now: Number.isFinite(Number(data.now)) ? Number(data.now) : Date.now()
          }));
        } catch (e) { fail(400, e.message); }
      }
      if (method === 'GET' && p === '/api/learner/review-queue') {
        const learnerId = words(url.searchParams.get('learnerId'), 64) || 'default';
        const series = words(url.searchParams.get('series') || url.searchParams.get('course'), 200);
        const includeUpcoming = url.searchParams.get('includeUpcoming') === '1' || url.searchParams.get('includeUpcoming') === 'true';
        const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit'), 10) || 20));
        const rawNow = url.searchParams.get('now');
        const now = rawNow && Number.isFinite(Number(rawNow)) ? Number(rawNow) : Date.now();
        return json(res, 200, learner.getReviewQueue({ learnerId, series, includeUpcoming, limit, now }));
      }
      if (method === 'POST' && p === '/api/learner/review-queue/submit') {
        const data = await body(req);
        try {
          return json(res, 200, learner.submitCardReview({
            learnerId: words(data.learnerId, 64) || 'default',
            cardId: words(data.cardId, 64),
            rating: Number.isInteger(data.rating) ? data.rating : null,
            selectedOption: Number.isInteger(data.selectedOption) ? data.selectedOption : null,
            misconception: words(data.misconception, 500),
            now: Number.isFinite(Number(data.now)) ? Number(data.now) : Date.now()
          }));
        } catch (e) { fail(400, e.message); }
      }
      if (method === 'GET' && p === '/api/learner/recommend') {
        const learnerId = words(url.searchParams.get('learnerId'), 64) || 'default';
        const goal = words(url.searchParams.get('goal'), 500);
        const rawIds = url.searchParams.get('ids');
        const materialIds = rawIds ? rawIds.split(',').map(s => s.trim()).filter(Boolean) : null;
        const series = words(url.searchParams.get('series') || url.searchParams.get('course'), 200);
        const budgetMinutes = Number(url.searchParams.get('budgetMinutes') || 20);
        const rawNow = url.searchParams.get('now');
        const now = rawNow && Number.isFinite(Number(rawNow)) ? Number(rawNow) : Date.now();
        return json(res, 200, learner.buildAdaptivePlan({ learnerId, goal, materialIds, series, budgetMinutes, now }));
      }
      if (method === 'GET' && p === '/api/history') return json(res, 200, history.all());
      if (method === 'POST' && p === '/api/attempt') {
        const data = await body(req);
        const record = await history.attempt(data);
        const quiz = history.all().quizzes.find(q => q.uuid === data.quizId);
        const learningUpdate = quiz ? learner.recordQuizAttempt({
          learnerId: words(data.learnerId, 64) || 'default',
          quiz,
          answers: data.answers,
          usedHint: Boolean(data.usedHint),
          now: Number.isFinite(Number(data.now)) ? Number(data.now) : Date.now()
        }) : null;
        return json(res, 200, { ...record, ...(learningUpdate ? { learningUpdate } : {}) });
      }
      const match = /^\/api\/media\/([\da-f-]{36})(?:\/(file|page|text|objects|captions|transcript|transcribe|search|chunks|content))?$/.exec(p);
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
      if (match && method === 'GET' && match[2] === 'chunks') {
        const item = get(match[1]);
        return json(res, 200, { id: item.id, name: item.name, chunks: store.getMaterialChunks(item.id) });
      }
      if (match && method === 'GET' && match[2] === 'transcript') {
        const item = get(match[1]);
        if (item.kind !== 'video') fail(400, '仅视频资料支持读取语音转写。');
        const hasCaptions = (item.cues?.length ?? 0) > 0;
        const hasAsr = (item.transcript?.length ?? 0) > 0;
        return json(res, 200, {
          id: item.id,
          name: item.name,
          duration: item.duration,
          source: hasCaptions ? 'captions' : hasAsr ? 'asr' : 'none',
          captions: item.cues ?? [],
          segments: item.transcript ?? [],
          meta: item.transcriptMeta ?? null
        });
      }
      if (match && method === 'GET' && match[2] === 'content') {
        const item = get(match[1]);
        if (item.kind !== 'markdown') fail(400, '仅文本/Markdown 资料支持读取正文片段。');
        const section = url.searchParams.get('section');
        if (section) {
          const found = (item.sections ?? []).find(s => s.section === section);
          if (!found) fail(404, '片段不存在。');
          return json(res, 200, { id: item.id, name: item.name, section: found });
        }
        const raw = await readFile(pathOf(item), 'utf8');
        return json(res, 200, { id: item.id, name: item.name, content: raw, sections: item.sections ?? [] });
      }
      if (match && method === 'PATCH' && !match[2]) {
        const item = get(match[1]);
        const data = await body(req);
        const series = words(data.series ?? data.course, 200);
        store.updateMaterialSeries(item.id, series);
        item.series = series;
        return json(res, 200, summary(item));
      }
      if (method === 'POST' && ['/api/plan', '/api/ask', '/api/quiz', '/api/experiment'].includes(p)) {
        if (writing || generating) fail(409, '另一个任务正在运行，请稍后重试。');
        generating = true;
        try {
          const data = await body(req, 24_000);
          const run = model(data.provider);
          if (p === '/api/experiment') {
            const result = await generateExperiment({ data, item: get(data.id), pathOf, complete: run,
              image: (item, page, size) => pages.get(item, page, size), textOnly: data.textOnly === true });
            return json(res, 200, result);
          }
          const gradedQuiz = p === '/api/quiz' && data.learner !== undefined;
          if (gradedQuiz) learnerId(data.learner);
          const result = await learn(p.slice(5), data, {
            get, pathOf, history, complete: run, image: pages.get, store, learner,
            // Keep submitted practice answers out of the shared workspace history.
            onQuiz: gradedQuiz ? questions => practice.startQuiz(get(data.id), data, questions) : undefined
          });
          return json(res, 200, result);
        } finally { generating = false; }
      }
      const sample = method === 'POST' && p === '/api/media/sample';
      const upload = sample || (method === 'POST' && p === '/api/media');
      const caption = match && method === 'POST' && match[2] === 'captions';
      const transcribeReq = match && method === 'POST' && match[2] === 'transcribe';
      const remove = match && method === 'DELETE' && !match[2];
      if (!(upload || caption || transcribeReq || remove)) fail(404, '页面或接口不存在。');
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
          if (!Object.hasOwn(types, ext)) fail(415, '请选择 PDF、MP4、M4V、MOV、WebM、Markdown 或 TXT 文件。');
          const length = Number(req.headers['content-length']);
          if (!sample && (!Number.isSafeInteger(length) || length < 1 || length > maxUpload)) fail(413, '文件不能为空或超过 4 GiB。');
          const id = randomUUID(), dir = join(directory, id);
          await mkdir(dir, { mode: 0o700 });
          try {
            const series = words(url.searchParams.get('series') || url.searchParams.get('course'), 200);
            const item = { id, name, ext, series, sizeBytes: length };
            const path = pathOf(item);
            if (sample) item.sample = true;
            const input = sample ? createReadStream(join(root, 'public', 'selection-sort.pdf')) : req;
            await pipeline(input, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
            Object.assign(item, await inspect(path, ext).catch(e => fail(422, e.message)));
            const duplicate = item.sha256 ? store.findBySha256(item.sha256) : null;
            const saved = await save(item);
            startIndex(saved, path, { onIndexed: syncIndexed });
            const out = summary(saved);
            if (duplicate) out.duplicateOf = duplicate.id;
            return json(res, 201, out);
          } catch (e) { await rm(dir, { recursive: true, force: true }); throw e; }
        }
        const item = get(match[1]);
        if (caption) {
          if (item.kind !== 'video') fail(400, '仅视频支持导入字幕。');
          const { text } = await body(req, 2 * 1024 * 1024);
          const cues = parseCaptions(words(text, 1024 * 1024)).filter(c => c.start < item.duration);
          if (!cues.length) fail(422, '未找到与视频时长匹配的字幕；请使用 UTF-8 的 SRT 或 VTT。');
          stopIndex(item);
          const next = await save({ ...item, cues });
          startIndex(next, pathOf(next), { onIndexed: syncIndexed });
          return json(res, 200, summary(next));
        }
        if (transcribeReq) {
          if (item.kind !== 'video') fail(400, '仅视频支持语音转写。');
          const data = await body(req, 4 * 1024 * 1024);
          let segments = [];
          let transcriptMeta = { mode: 'imported', createdAt: now() };
          if (data.segments !== undefined || typeof data.text === 'string') {
            segments = parseTranscriptPayload(data.segments ?? data.text, item.duration);
            if (data.meta && typeof data.meta === 'object') {
              transcriptMeta = { ...transcriptMeta, ...data.meta, createdAt: now() };
            }
          } else {
            const result = await runTranscribe(pathOf(item), item, {
              language: words(data.language, 24) || undefined,
              baseUrl: words(data.baseUrl, 400) || undefined,
              apiKey: words(data.apiKey, 400) || undefined,
              model: words(data.model, 120) || undefined
            });
            segments = parseTranscriptPayload(result?.segments ?? result, item.duration);
            transcriptMeta = result?.meta ?? { mode: asr.mode, model: asr.model, createdAt: now() };
          }
          if (!segments.length) fail(422, '未能提取有效的时间戳语音转写片段。');
          stopIndex(item);
          const next = await save({ ...item, transcript: segments, transcriptMeta });
          startIndex(next, pathOf(next), { onIndexed: syncIndexed });
          return json(res, 200, { ...summary(next), segmentCount: segments.length, segments });
        }
        // Hide the original before the first asynchronous deletion step.
        stopIndex(item);
        library.delete(item.id);
        pages.invalidate(item.id);
        try {
          await rm(join(directory, item.id), { recursive: true, force: true });
          store.deleteMaterial(item.id);
        } catch (error) {
          library.set(item.id, item);
          startIndex(item, pathOf(item), { onIndexed: syncIndexed });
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
  server.once('close', () => { try { store.close(); } catch {} });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('用法：node --env-file-if-exists=.env server.mjs\n环境变量：AI_PROTOCOL、AI_BASE_URL、AI_MODEL、AI_API_KEY 或 DEEPSEEK_API_KEY、PORT（默认 8787）、KNOWFLOW_LAN=1（开启局域网 Android 多端协同）。');
  } else {
    const port = Number(process.env.PORT ?? 8787);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是 1–65535 的整数。');
    const allowLan = process.env.KNOWFLOW_LAN === '1';
    const host = allowLan ? '0.0.0.0' : '127.0.0.1';
    const server = await makeServer({ allowLan });
    server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? '端口已占用，请设置 PORT 后重试。' : e.message); process.exitCode = 1; });
    server.listen(port, host, () => {
      console.log(`KnowFlow: http://127.0.0.1:${port}/`);
      console.log(`KnowFlow Mobile: http://127.0.0.1:${port}/mobile`);
      if (allowLan) {
        for (const addr of listLanAddresses()) {
          console.log(`KnowFlow LAN (${addr.interface}): http://${addr.address}:${port}/mobile`);
        }
      }
    });
  }
}
