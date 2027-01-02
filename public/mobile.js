// Offline-first mobile companion app for Android WebView & mobile browsers.
// Pocket UI: handoff hero, offline FSRS flashcards, camera capture, LAN pairing,
// cross-material FTS search, voice notes, PWA offline shell, and PDF/Markdown preview.
import { bindHoldToSpeak } from './voice-input.js';

const STORE_CFG = 'knowflow-mobile-cfg-v1';
const STORE_CACHE = 'knowflow-mobile-bundle-v1';
const STORE_QUEUE = 'knowflow-mobile-pending-v1';
const STORE_POS = 'knowflow-mobile-pos-v1';
const LEARNER_KEY = 'knowflow-learner';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

const paths = [
  'M3 5Q7 3 12 6Q17 3 21 5V20Q16 18 12 21Q8 18 3 20ZM12 6V21',
  'M3 9L12 4L21 9L12 14ZM3 13L12 18L21 13M3 17L12 22L21 17',
  'M3 7H7L9 4H15L17 7H21V20H3ZM16 13A4 4 0 1 1 8 13A4 4 0 1 1 16 13',
  'M10 14Q7 11 11 7L14 4A4.3 4.3 0 0 1 20 10L17 13M14 10Q17 13 13 17L10 20A4.3 4.3 0 0 1 4 14L7 11',
  'M17 10A7 7 0 1 1 3 10A7 7 0 1 1 17 10M15 15L21 21',
  'M9 6L15 12L9 18',
  'M4 12H20M14 6L20 12L14 18',
  'M2 4H22V16H2ZM12 16V20M7 20H17'
];
const icon = i => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[i]}"/></svg>`;
const repeat = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
const art = `<svg class="art" viewBox="0 0 352 208" preserveAspectRatio="none"><circle cx="284" cy="52" r="26" fill="#ffda85"/>${repeat(40, i => `<path d="M55 ${234 + i * 2} C184 ${224 - i * 5} 217 ${45 + i * 6} 380 ${90 - i * 1.8}" fill="none" stroke="#d8e7ff" stroke-width=".85"/>`)}</svg>`;

const TAB_DEFS = [
  { id: 'handoff', label: '学习', icon: 0 },
  { id: 'review', label: '复习', icon: 1 },
  { id: 'capture', label: '采集', icon: 2 },
  { id: 'sync', label: '设备', icon: 3 }
];

let tab = 'handoff';
let cfg = readJson(STORE_CFG, { serverUrl: '', token: '', deviceName: detectDeviceName(), deviceId: '' });
let bundle = readJson(STORE_CACHE, null);
let pendingOps = readJson(STORE_QUEUE, []);
let posMap = readJson(STORE_POS, {});
let searchQuery = '';
let searchResult = null;
let searchSeq = 0;
let searchTimer = null;
let capturedImageData = '';
let revealed = false;
let revealedCardId = '';
let sessionDone = 0;

$('#m-search-btn').innerHTML = icon(4);

function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveJson(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
}
function getLearner() {
  try { return localStorage.getItem(LEARNER_KEY) || 'me'; } catch { return 'me'; }
}
function toggleLearner() {
  const next = getLearner() === 'peer' ? 'me' : 'peer';
  try { localStorage.setItem(LEARNER_KEY, next); } catch {}
  return next;
}
function detectDeviceName() {
  try {
    if (window.KnowFlowAndroid?.getDeviceInfo) {
      const info = JSON.parse(window.KnowFlowAndroid.getDeviceInfo());
      return info.model || 'Android 手机';
    }
  } catch {}
  return /Android/i.test(navigator.userAgent) ? 'Android 手机' : '移动浏览器';
}
function apiBase() {
  return (cfg.serverUrl || '').trim().replace(/\/+$/, '');
}
function headers(extra = {}) {
  return { ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}), ...extra };
}
function toast(msg, err = false) {
  const el = $('#m-toast');
  if (!msg) { el.hidden = true; return; }
  el.textContent = msg;
  el.className = err ? 'err' : '';
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 3000);
}
function fmtLoc(loc = {}) {
  if (loc.label) return loc.label;
  if (loc.page) return `第 ${loc.page} 页`;
  if (loc.section) return loc.section;
  if (Number.isFinite(loc.start)) return `${Math.floor(loc.start / 60)}:${String(Math.floor(loc.start % 60)).padStart(2, '0')}`;
  if (Number.isFinite(loc.time)) return `${Math.floor(loc.time / 60)}:${String(Math.floor(loc.time % 60)).padStart(2, '0')}`;
  return '首页';
}
function cleanName(name = '') {
  return String(name).replace(/\.(pdf|md|markdown|mp4|mkv|mov|webm|mp3|wav)$/i, '');
}
function dateLabel() {
  const d = new Date();
  const weeks = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 · ${weeks[d.getDay()]}`;
}

async function apiFetch(path, options = {}) {
  const res = await fetch(apiBase() + path, { ...options, headers: headers(options.headers || {}) });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || `请求失败 (${res.status})`);
  return data;
}

function dueCount() {
  return (bundle?.reviewQueue?.items ?? []).filter(c => c.isDue).length;
}
function updateHeaderStatus() {
  const avatar = $('#m-profile-btn');
  avatar.textContent = getLearner() === 'peer' ? 'B' : 'A';
  avatar.classList.toggle('offline', !navigator.onLine);
  avatar.title = `${getLearner() === 'peer' ? '档案 B' : '档案 A'} · ${navigator.onLine ? '在线' : '离线'}（点击切换档案）`;
  const due = dueCount();
  const dot = $('.nav-dot');
  if (dot) { dot.textContent = String(due); dot.hidden = due === 0; }
}

async function syncNow(silent = false) {
  if (!navigator.onLine) {
    if (!silent) toast('当前离线，操作将在联网后自动同步。');
    updateHeaderStatus();
    return;
  }
  const learnerId = getLearner();
  try {
    if (pendingOps.length) {
      const regular = pendingOps.filter(op => op.type !== 'capture');
      const captures = pendingOps.filter(op => op.type === 'capture');
      if (regular.length) {
        await apiFetch('/api/sync/push', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ learnerId, operations: regular })
        });
      }
      for (const cap of captures) {
        await apiFetch('/api/sync/capture', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cap.payload)
        });
      }
      pendingOps = [];
      saveJson(STORE_QUEUE, pendingOps);
    }
    bundle = await apiFetch(`/api/sync/pull?learnerId=${encodeURIComponent(learnerId)}`);
    saveJson(STORE_CACHE, bundle);
    updateHeaderStatus();
    render();
    if (!silent) toast('已同步最新资料与复习进度');
  } catch (err) {
    updateHeaderStatus();
    if (!silent) toast(err.message, true);
  }
}

function enqueueOp(op) {
  pendingOps.push({ opId: `mob_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, timestamp: Date.now(), ...op });
  saveJson(STORE_QUEUE, pendingOps);
  updateHeaderStatus();
}

function coverSvg(i) {
  const colors = ['#282f51', '#f5ad79', '#bad6c2', '#bacafb'];
  const k = i % 4;
  const inner = repeat(9, j => k === 1
    ? `<circle cx="38" cy="37" r="${4 + j * 3}" stroke="#8b3829" fill="none"/>`
    : k === 2
      ? `<rect x="${7 + j * 4}" y="${43 - j * 4}" width="3" height="40" fill="#235244"/>`
      : `<path d="M5 ${18 + 4 * j} Q25 ${48 + j * 2} 46 ${7 + j * 4}" stroke="#e1e6ff" fill="none"/>`);
  return `<svg class="cover" viewBox="0 0 43 55" style="background:${colors[k]}">${inner}</svg>`;
}

function bookRow(m, i) {
  const handPage = bundle?.handoff?.materialId === m.id ? bundle.handoff.locator?.page : 0;
  const pos = posMap[m.id] || handPage || 1;
  const kindLabel = m.kind === 'pdf' ? 'PDF' : m.kind === 'video' ? '视频' : '笔记';
  const sub = m.pages
    ? `${kindLabel}　·　${pos} / ${m.pages} 页`
    : m.sections ? `${kindLabel}　·　共 ${m.sections} 节` : `${kindLabel}　·　${esc(m.series || '资料')}`;
  return `<button type="button" class="book" data-act="open-mat" data-id="${esc(m.id)}" data-kind="${esc(m.kind)}">
    ${coverSvg(i)}<div>${esc(cleanName(m.name))}<small>${sub}</small></div>${icon(5)}</button>`;
}

function renderHandoff() {
  const handoff = bundle?.handoff;
  const due = dueCount();
  const items = bundle?.reviewQueue?.items ?? [];
  const totalCards = items.length;
  const donePct = totalCards ? Math.min(100, Math.round(((totalCards - due) / totalCards) * 100)) : 0;
  const mats = bundle?.materials ?? [];
  const heroTitle = handoff ? cleanName(handoff.materialName) : '开启接续学习';
  const heroSub = handoff ? `${fmtLoc(handoff.locator)}${handoff.deviceName ? ' · ' + handoff.deviceName : ''}` : (mats.length ? '从最近阅读的资料继续翻阅' : '在电脑端阅读后同步即可接续');
  return `
    <div class="row"><h1>继续学习</h1><small>${dateLabel()}</small></div>
    <div class="hero">${art}<div class="tag">${icon(7)} ${handoff ? '来自电脑' : 'KnowFlow Pocket'}</div>
      <h2>${esc(heroTitle)}</h2><small>${esc(heroSub)}</small>
      ${handoff
        ? `<button type="button" class="pill" data-act="open-handoff">继续阅读 ${icon(6)}</button>`
        : `<button type="button" class="pill" data-act="sync-now">${mats.length ? '同步最新进度' : '立即同步'} ${icon(6)}</button>`}
    </div>
    <button type="button" class="review" data-act="go-review">
      <span class="ring" style="--pct:${due || !totalCards ? 0 : donePct}%">${due || (totalCards ? '✓' : 0)}</span>
      <div>今日待复习<small>${due ? `共 ${totalCards} 张卡 · 离线也可刷题` : totalCards ? '本轮到期卡片已清完' : '暂无复习卡片'}</small></div>${icon(5)}
    </button>
    <div class="row" style="margin-bottom:5px"><h2>最近阅读</h2>
      <button type="button" class="muted" data-act="go-search">全部资料 ${icon(5)}</button></div>
    ${mats.length ? mats.slice(0, 3).map((m, i) => bookRow(m, i)).join('') : '<p class="empty-note">同步后，你的资料会出现在这里。</p>'}`;
}

function answerText(card) {
  const parts = [];
  if (Number.isInteger(card.answer) && card.options?.[card.answer]) parts.push(`正确答案：${card.options[card.answer]}`);
  else if (typeof card.answer === 'string' && card.answer.trim()) parts.push(card.answer.trim());
  if (card.explanation) parts.push(card.explanation);
  return parts.join('\n') || '根据回忆程度评分，更新下次复习时间。';
}

function renderReview() {
  const cards = bundle?.reviewQueue?.items ?? [];
  const dueCards = cards.filter(c => c.isDue);
  const current = dueCards[0] || (!sessionDone ? cards[0] : null);
  const total = sessionDone + dueCards.length || cards.length;
  const done = Math.max(0, total - dueCards.length);
  if (!current) {
    return `<h1>今日复习</h1><div class="panel flash"><small>全部完成</small><h2>今日没有待复习卡片</h2><button type="button" class="muted src-link" data-act="go-home">返回继续学习 ${icon(6)}</button></div>`;
  }
  if (revealedCardId !== current.cardId) { revealedCardId = current.cardId; revealed = false; }
  const opts = current.options?.length ? `<div class="opts">${current.options.map((o, i) =>
    `<button type="button" class="opt" data-act="answer-opt" data-card="${esc(current.cardId)}" data-opt="${i}">${String.fromCharCode(65 + i)}. ${esc(o)}</button>`).join('')}</div>` : '';
  return `
    <h1>今日复习</h1>
    <div class="row"><small>${done} / ${total} 张</small><small>剩 ${dueCards.length} 张到期</small></div>
    <progress style="width:100%;accent-color:#354beb" value="${done}" max="${total || 1}"></progress>
    <div class="panel flash">
      <small>${esc([current.materialName && cleanName(current.materialName), current.conceptName].filter(Boolean).join('　/　') || 'FSRS 记忆卡片')}</small>
      <h2>${esc(current.prompt)}</h2>
      ${opts}
      ${revealed ? `<div id="m-answer">${esc(answerText(current)).replaceAll('\n', '<br>')}</div>` : ''}
    </div>
    ${revealed
      ? `<div class="grade-row">${[['忘了', 1], ['模糊', 2], ['记得', 3], ['轻松', 4]].map(([t, r]) => `<button type="button" class="primary" data-act="rate-card" data-card="${esc(current.cardId)}" data-rate="${r}">${t}</button>`).join('')}</div>`
      : `<button type="button" class="primary" data-act="reveal">查看答案</button>`}
    ${current.materialId ? `<button type="button" class="src-link" data-act="open-card-src" data-id="${esc(current.materialId)}" data-page="${current.locator?.page ?? ''}" data-section="${esc(current.locator?.section ?? '')}">回看原出处 · ${esc(fmtLoc(current.locator))}</button>` : ''}`;
}

function renderCapture() {
  const recent = bundle?.captures ?? [];
  return `
    <h1>快速采集</h1>
    <form id="m-capture-form">
      <label class="photo${capturedImageData ? ' has-img' : ''}" ${capturedImageData ? `style="background-image:url('${capturedImageData}')"` : ''}>
        ${capturedImageData ? '' : `${icon(2)}拍照或选择图片`}
        <input id="m-photo-input" type="file" accept="image/*" capture="environment" hidden>
      </label>
      <input name="title" placeholder="标题" maxlength="100" aria-label="标题">
      <input name="series" placeholder="课程 / 系列（默认：移动现场采集）" maxlength="80" aria-label="所属课程">
      <textarea name="noteText" rows="6" placeholder="记下想法或疑问，或按住下方语音记笔记…" aria-label="随手笔记"></textarea>
      <div class="line" style="margin:8px 0">
        <button type="button" id="m-voice-note" class="pill voice-btn" style="position:static;flex:1">🎤 按住说话记笔记</button>
      </div>
      <button type="submit" class="primary">保存到资料库</button>
    </form>
    ${recent.length ? `<div class="row" style="margin-top:14px"><h2>最近采集</h2><small>${recent.length} 条</small></div>
      ${recent.slice(0, 5).map(c => `<div class="cap-item"><b>${esc(c.title || '未命名采集')}</b><small style="display:block;margin-top:4px">${esc((c.noteText || '图片板书记录').slice(0, 60))}</small></div>`).join('')}` : ''}`;
}

function syncStatusText() {
  const pending = pendingOps.length;
  if (!navigator.onLine) return `离线模式 · 待回传 ${pending} 条`;
  if (pending) return `在线 · 待回传 ${pending} 条`;
  if (bundle) return `已连接 · ${new Date(bundle.serverTime).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 同步`;
  return cfg.token ? '已绑定令牌 · 尚未同步' : '同机直连 · 尚未同步';
}

function renderSync() {
  const isNative = Boolean(window.KnowFlowAndroid);
  return `
    <h1>我的设备</h1>
    <div class="panel line">${icon(7)}<div><b>${esc(cfg.deviceName)}</b><br><small>${syncStatusText()}</small></div></div>
    <button type="button" class="primary" data-act="sync-now">立即同步</button>
    <button type="button" class="review" data-act="open-pair">${icon(3)}<div>添加设备<small>${cfg.token ? '已绑定配对设备 · 点击管理' : '输入六位配对码配对电脑'}</small></div>${icon(5)}</button>
    <div class="panel line"><div><b>学习档案</b><br><small>当前：${getLearner() === 'peer' ? '档案 B' : '档案 A'}（点头像也可切换）</small></div>
      <button type="button" class="pill" style="position:static;color:#2332a9" data-act="toggle-profile">切换</button></div>
    <p class="muted" style="margin-top:14px;font-size:12px">${isNative ? 'Android 原生容器' : '移动网页'} · <a href="/">打开桌面完整版</a></p>`;
}

function renderBookList() {
  const q = searchQuery.trim().toLowerCase();
  const mats = (bundle?.materials ?? []).filter(m => !q || `${m.name} ${m.series || ''}`.toLowerCase().includes(q));
  return mats.length
    ? mats.map((m, i) => bookRow(m, i)).join('')
    : `<p class="empty-note">${q ? '没有找到相关资料' : '暂无同步资料，点底部「设备」立即同步。'}</p>`;
}

function searchOutHtml() {
  if (!searchResult) return '';
  return searchResult.results?.length
    ? `<div class="row" style="margin-top:14px"><h2>全文检索</h2><small>${searchResult.results.length} 条</small></div>${searchResult.results.map(r => `
      <button type="button" class="search-hit" data-act="open-card-src" data-id="${esc(r.materialId)}" data-page="${r.page ?? r.locator?.page ?? ''}" data-section="${esc(r.section ?? r.locator?.section ?? '')}">
        <div><b style="font-size:13px">${esc(cleanName(r.materialName))} · ${esc(fmtLoc(r.locator || r))}</b><p>${esc(String(r.snippet || '').slice(0, 120))}</p></div>
      </button>`).join('')}`
    : '<p class="empty-note">未检索到匹配片段。</p>';
}

function renderSearch() {
  return `
    <h1>全部资料</h1>
    <form id="m-search-form"><input id="m-search-q" type="search" value="${esc(searchQuery)}" placeholder="搜索资料" autocomplete="off"></form>
    <div id="m-book-list">${renderBookList()}</div>
    <div id="m-search-out">${searchOutHtml()}</div>`;
}

function renderNav() {
  const due = dueCount();
  $('nav.m-nav').innerHTML = TAB_DEFS.map(t => `<button type="button" data-tab="${t.id}" class="${tab === t.id ? 'active' : ''}">${icon(t.icon)}${t.label}${t.id === 'review' && due ? `<span class="nav-dot">${due}</span>` : ''}</button>`).join('');
}

function render(keepScroll = false) {
  const m = $('#m-main');
  const top = m.scrollTop;
  renderNav();
  m.innerHTML = tab === 'handoff' ? renderHandoff()
    : tab === 'review' ? renderReview()
      : tab === 'capture' ? renderCapture()
        : tab === 'sync' ? renderSync()
          : renderSearch();
  m.scrollTop = keepScroll ? top : 0;
  updateHeaderStatus();
  bindForms();
}

async function runFullTextSearch(q) {
  const seq = ++searchSeq;
  try {
    const data = await apiFetch('/api/search?q=' + encodeURIComponent(q) + '&limit=10');
    if (seq !== searchSeq) return;
    searchResult = data;
    const out = $('#m-search-out');
    if (out) out.innerHTML = searchOutHtml();
  } catch (err) {
    if (seq === searchSeq) toast(err.message, true);
  }
}

async function openPreview({ materialId, kind, page, section }) {
  const dlg = $('#m-preview');
  const mat = (bundle?.materials ?? []).find(m => m.id === materialId);
  const k = kind || mat?.kind || (page ? 'pdf' : 'markdown');
  dlg.innerHTML = `<div class="dlg-head"><strong>${esc(cleanName(mat?.name || '原出处预览'))}</strong>
    <button type="button" class="dlg-close" id="m-close-prev">关闭</button></div><div id="m-prev-body"><p class="muted">加载中…</p></div>`;
  if (!dlg.open) dlg.showModal();
  dlg.querySelector('#m-close-prev').onclick = () => dlg.close();
  const body = dlg.querySelector('#m-prev-body');
  try {
    if (k === 'pdf') {
      const p = Math.max(1, Number(page) || 1);
      const pagePath = `/api/media/${materialId}/page?n=${p}`;
      const res = await fetch(apiBase() + pagePath, { headers: headers() });
      if (!res.ok) throw new Error('无法加载页面，查看高清页图需联网');
      const url = apiBase() ? apiBase() + pagePath : pagePath;
      body.innerHTML = `<div class="prev-nav">
        <button type="button" id="m-prev-p" ${p <= 1 ? 'disabled' : ''}>上一页</button>
        <small>第 ${p} / ${mat?.pages || '?'} 页</small>
        <button type="button" id="m-next-p" ${mat?.pages && p >= mat.pages ? 'disabled' : ''}>下一页</button>
      </div><img src="${url}" alt="第 ${p} 页">`;
      body.querySelector('#m-prev-p').onclick = () => openPreview({ materialId, kind: 'pdf', page: p - 1 });
      body.querySelector('#m-next-p').onclick = () => openPreview({ materialId, kind: 'pdf', page: p + 1 });
      posMap[materialId] = p;
      saveJson(STORE_POS, posMap);
      reportHandoff(materialId, { page: p });
    } else if (k === 'markdown') {
      const data = await apiFetch(`/api/media/${materialId}/content` + (section ? `?section=${encodeURIComponent(section)}` : ''));
      const text = data.section ? data.section.text : data.content;
      body.innerHTML = `<pre style="white-space:pre-wrap;font:inherit;line-height:1.7;margin:0;font-size:13px">${esc(text)}</pre>`;
      reportHandoff(materialId, { section: section || data.sections?.[0]?.section });
    } else {
      body.innerHTML = '<p class="muted">视频原件请在桌面端播放，已为你记录接续位置。</p>';
      reportHandoff(materialId, page ? { page } : {});
    }
  } catch (err) {
    body.innerHTML = `<p style="color:var(--danger);font-size:13px">${esc(err.message)}</p>`;
  }
}

function reportHandoff(materialId, locator) {
  if (!navigator.onLine) {
    enqueueOp({ type: 'handoff', materialId, locator });
    return;
  }
  apiFetch('/api/sync/handoff', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ learnerId: getLearner(), materialId, locator, deviceName: cfg.deviceName })
  }).catch(() => enqueueOp({ type: 'handoff', materialId, locator }));
}

function compressPhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(String(reader.result));
      img.onload = () => {
        const max = 1400;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function openPairDialog() {
  const dlg = $('#m-pair');
  dlg.innerHTML = `<h2>配对设备</h2>
    <form id="m-pair-form">
      <input name="serverUrl" value="${esc(cfg.serverUrl)}" placeholder="电脑地址（同机留空），如 http://192.168.1.8:8787" aria-label="服务地址">
      <input name="code" inputmode="numeric" maxlength="6" placeholder="输入六位配对码" aria-label="配对码">
      <input name="deviceName" value="${esc(cfg.deviceName)}" maxlength="50" placeholder="本机名称" aria-label="本机名称">
      <button type="submit" class="primary">配对并同步</button>
    </form>
    <div class="line"><button type="button" class="muted" data-act="clear-pair">清除绑定</button><button type="button" class="muted" id="m-pair-close">关闭</button></div>`;
  dlg.showModal();
  dlg.querySelector('#m-pair-close').onclick = () => dlg.close();
  dlg.querySelector('#m-pair-form').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    cfg.serverUrl = String(fd.get('serverUrl') || '').trim().replace(/\/+$/, '');
    cfg.deviceName = String(fd.get('deviceName') || detectDeviceName()).trim();
    const code = String(fd.get('code') || '').trim();
    saveJson(STORE_CFG, cfg);
    if (!code) {
      dlg.close();
      await syncNow();
      return;
    }
    try {
      const res = await apiFetch('/api/sync/pair/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, deviceName: cfg.deviceName, platform: 'android' })
      });
      cfg.token = res.token;
      cfg.deviceId = res.deviceId;
      saveJson(STORE_CFG, cfg);
      toast('配对成功，正在同步');
      dlg.close();
      await syncNow(true);
    } catch (err) { toast(err.message, true); }
  };
}

function bindForms() {
  const photoInput = $('#m-photo-input');
  if (photoInput) {
    photoInput.onchange = async () => {
      const f = photoInput.files?.[0];
      if (!f) return;
      try {
        capturedImageData = await compressPhoto(f);
        render(true);
      } catch (e) { toast(e.message, true); }
    };
  }
  const capForm = $('#m-capture-form');
  if (capForm) {
    const voiceBtn = $('#m-voice-note');
    const noteArea = capForm.querySelector('textarea[name="noteText"]');
    if (voiceBtn && noteArea) {
      let baseText = '';
      bindHoldToSpeak(voiceBtn, {
        onStart() {
          baseText = noteArea.value.trim();
          voiceBtn.textContent = '🔴 正在聆听，松开结束…';
        },
        onInterim(preview) {
          noteArea.value = baseText ? `${baseText}\n${preview}` : preview;
        },
        onResult({ transcript }) {
          noteArea.value = baseText ? `${baseText}\n${transcript}` : transcript;
          toast('语音转写已完成，可直接保存或补充编辑');
        },
        onEnd() {
          voiceBtn.textContent = '🎤 按住说话记笔记';
        },
        onError(msg) {
          toast(msg, true);
        }
      });
    }
    capForm.onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(capForm);
      const payload = {
        learnerId: getLearner(),
        title: String(fd.get('title') || '').trim() || '现场采集',
        series: String(fd.get('series') || '').trim() || '移动现场采集',
        noteText: String(fd.get('noteText') || '').trim(),
        imageBase64: capturedImageData
      };
      if (!payload.noteText && !payload.imageBase64) return toast('请先拍一张照片或写下笔记', true);
      if (!navigator.onLine) {
        enqueueOp({ type: 'capture', payload });
        capturedImageData = '';
        render();
        return toast('已离线暂存，联网后自动入库');
      }
      try {
        await apiFetch('/api/sync/capture', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        capturedImageData = '';
        await syncNow(true);
        toast('已保存并同步到资料库');
      } catch (err) { toast(err.message, true); }
    };
  }
  const searchForm = $('#m-search-form');
  if (searchForm) {
    searchForm.onsubmit = e => {
      e.preventDefault();
      const q = $('#m-search-q').value.trim();
      if (q) runFullTextSearch(q);
    };
    $('#m-search-q').oninput = e => {
      searchQuery = e.target.value;
      $('#m-book-list').innerHTML = renderBookList();
      clearTimeout(searchTimer);
      const q = searchQuery.trim();
      if (!q) { searchSeq++; searchResult = null; $('#m-search-out').innerHTML = ''; return; }
      searchTimer = setTimeout(() => runFullTextSearch(q), 450);
    };
  }
}

async function submitReviewAction({ cardId, rating, selectedOption }) {
  const card = (bundle?.reviewQueue?.items ?? []).find(c => c.cardId === cardId);
  const op = { type: 'review_submit', cardId, ...(rating ? { rating } : {}), ...(Number.isInteger(selectedOption) ? { selectedOption } : {}) };
  if (card) {
    const isMiss = rating === 1 || rating === 2 || (Number.isInteger(selectedOption) && Number.isInteger(card.answer) && selectedOption !== card.answer);
    card.isDue = isMiss;
    if (!isMiss) sessionDone += 1;
    saveJson(STORE_CACHE, bundle);
  }
  revealed = false;
  enqueueOp(op);
  render(true);
  if (navigator.onLine) {
    await syncNow(true);
  }
}

document.addEventListener('click', async e => {
  const navBtn = e.target.closest('.m-nav button');
  if (navBtn) { tab = navBtn.dataset.tab; render(); return; }

  const actEl = e.target.closest('[data-act]');
  if (!actEl) return;
  const act = actEl.dataset.act;
  if (act === 'go-home') { tab = 'handoff'; render(); }
  else if (act === 'go-search') { tab = 'search'; render(); }
  else if (act === 'go-review') { tab = 'review'; render(); }
  else if (act === 'toggle-profile') {
    toggleLearner();
    sessionDone = 0;
    await syncNow(true);
    render();
    toast(`已切换至 ${getLearner() === 'peer' ? '档案 B' : '档案 A'}`);
  } else if (act === 'sync-now') { await syncNow(); }
  else if (act === 'open-pair') { openPairDialog(); }
  else if (act === 'open-handoff' && bundle?.handoff) {
    openPreview({ materialId: bundle.handoff.materialId, kind: bundle.handoff.kind, ...bundle.handoff.locator });
  } else if (act === 'open-mat') {
    openPreview({ materialId: actEl.dataset.id, kind: actEl.dataset.kind, page: posMap[actEl.dataset.id] || 1 });
  } else if (act === 'open-card-src') {
    openPreview({ materialId: actEl.dataset.id, page: actEl.dataset.page ? Number(actEl.dataset.page) : undefined, section: actEl.dataset.section || undefined });
  } else if (act === 'reveal') {
    revealed = true;
    render(true);
  } else if (act === 'answer-opt') {
    await submitReviewAction({ cardId: actEl.dataset.card, selectedOption: Number(actEl.dataset.opt) });
  } else if (act === 'rate-card') {
    await submitReviewAction({ cardId: actEl.dataset.card, rating: Number(actEl.dataset.rate) });
  } else if (act === 'clear-pair') {
    cfg.token = ''; cfg.deviceId = ''; saveJson(STORE_CFG, cfg);
    $('#m-pair').close();
    render();
    toast('已清除本地设备绑定');
  }
});

window.addEventListener('online', () => {
  toast('网络已恢复，正在自动同步…');
  syncNow(true);
});
window.addEventListener('offline', () => {
  updateHeaderStatus();
  if (tab === 'sync') render(true);
  toast('已进入离线模式，复习与采集会继续缓存');
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
}

render();
syncNow(true);
