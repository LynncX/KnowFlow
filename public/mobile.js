// Offline-first mobile companion app for Android WebView & mobile browsers.
// Supports: LAN pairing (6-digit code -> Bearer token), offline FSRS review queue,
// automatic online flush, PC <-> Mobile reading handoff, and classroom photo capture.

const STORE_CFG = 'knowflow-mobile-cfg-v1';
const STORE_CACHE = 'knowflow-mobile-bundle-v1';
const STORE_QUEUE = 'knowflow-mobile-pending-v1';
const LEARNER_KEY = 'knowflow-learner';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

let tab = 'handoff';
let cfg = readJson(STORE_CFG, { serverUrl: '', token: '', deviceName: detectDeviceName(), deviceId: '' });
let bundle = readJson(STORE_CACHE, null);
let pendingOps = readJson(STORE_QUEUE, []);
let searchResult = null;
let capturedImageData = '';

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
  return {
    ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}),
    ...extra
  };
}
function toast(msg, err = false) {
  const el = $('#m-toast');
  if (!msg) { el.hidden = true; return; }
  el.textContent = msg;
  el.className = err ? 'err' : '';
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 3500);
}
function fmtLoc(loc = {}) {
  if (loc.label) return loc.label;
  if (loc.page) return `第 ${loc.page} 页`;
  if (loc.section) return loc.section;
  if (Number.isFinite(loc.start)) return `${Math.floor(loc.start / 60)}:${String(Math.floor(loc.start % 60)).padStart(2, '0')}`;
  if (Number.isFinite(loc.time)) return `${Math.floor(loc.time / 60)}:${String(Math.floor(loc.time % 60)).padStart(2, '0')}`;
  return '首页';
}

async function apiFetch(path, options = {}) {
  const res = await fetch(apiBase() + path, { ...options, headers: headers(options.headers || {}) });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || `请求失败 (${res.status})`);
  return data;
}

function updateHeaderStatus() {
  const online = navigator.onLine;
  const pending = pendingOps.length;
  $('#m-profile-btn').textContent = getLearner() === 'peer' ? '档案 B' : '档案 A';
  $('#m-sync-badge').textContent = !online
    ? `离线模式 · 待回传 ${pending} 条`
    : pending ? `在线 · 待回传 ${pending} 条`
      : bundle ? `已同步 · ${new Date(bundle.serverTime).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
        : '未同步';
  const due = (bundle?.reviewQueue?.items ?? []).filter(c => c.isDue).length;
  const dot = $('#m-due-dot');
  dot.textContent = String(due);
  dot.hidden = due === 0;
}

async function syncNow(silent = false) {
  if (!navigator.onLine) {
    if (!silent) toast('当前离线，操作已暂存本地队列，联网后自动同步。');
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
    if (!silent) toast('已与桌面知识库完成双向增量同步。');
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

function renderHandoff() {
  const handoff = bundle?.handoff;
  const sum = bundle?.state?.summary ?? { mastered: 0, learning: 0, needsReview: 0, averageMastery: 0 };
  const due = (bundle?.reviewQueue?.items ?? []).filter(c => c.isDue).length;
  const mats = bundle?.materials ?? [];
  return `
    <section class="card">
      <div class="row"><h3>多设备接续学习</h3><span class="badge">${handoff ? esc(handoff.deviceName) : '等待进度'}</span></div>
      ${handoff ? `
        <p class="muted">最近进度：<strong>${esc(handoff.materialName)}</strong> · ${esc(fmtLoc(handoff.locator))}</p>
        <button type="button" class="btn primary full" data-act="open-handoff">接续打开此位置</button>
      ` : '<p class="muted">在电脑端翻阅 PDF 或视频后，点右上角「同步」即可在手机端一键接续进度。</p>'}
    </section>
    <section class="card">
      <h3>${getLearner() === 'peer' ? '档案 B' : '档案 A'} · 记忆概览</h3>
      <div class="kpis">
        <div><b>${due}</b><span>待复习卡</span></div>
        <div><b>${sum.mastered}</b><span>已掌握</span></div>
        <div><b>${sum.averageMastery}%</b><span>平均掌握度</span></div>
      </div>
      <button type="button" class="btn full" data-act="go-review">${due ? `开始通勤刷题 (${due} 张待复习)` : '查看全部复习卡'}</button>
    </section>
    <section class="card">
      <h3>已同步资料库 (${mats.length})</h3>
      ${mats.length ? mats.slice(0, 12).map(m => `
        <div class="row" style="padding:8px 0;border-bottom:1px solid var(--line)">
          <div style="min-width:0;flex:1">
            <strong style="font-size:14px">${esc(m.name)}</strong>
            <div class="muted" style="margin:2px 0">${esc(m.series || m.kind)} · ${m.pages ? m.pages + ' 页' : m.sections ? m.sections + ' 节' : '视频'}</div>
          </div>
          <button type="button" class="btn small" data-act="open-mat" data-id="${esc(m.id)}" data-kind="${esc(m.kind)}">查看</button>
        </div>
      `).join('') : '<p class="muted">暂无同步资料，请先连接桌面端并点击「同步」。</p>'}
    </section>`;
}

function renderReview() {
  const cards = bundle?.reviewQueue?.items ?? [];
  const dueCards = cards.filter(c => c.isDue);
  const current = dueCards[0] || cards[0];
  if (!current) {
    return `<section class="card"><h3>通勤离线 FSRS 复习</h3><p class="muted">当前没有待复习卡片。可在桌面端做题或在「协同」页拉取最新离线包。</p></section>`;
  }
  const ret = Math.round((current.fsrs?.retrievability ?? 0) * 100);
  return `
    <section class="card">
      <div class="row">
        <span class="badge ${current.isDue ? 'due' : 'ok'}">${current.isDue ? `到期复习 · 剩 ${dueCards.length} 张` : '提前巩固'}</span>
        <small class="muted">保留率 ${ret}% · 稳定度 ${Number(current.fsrs?.stability ?? 0).toFixed(1)} 天</small>
      </div>
      ${current.conceptName ? `<p class="muted" style="margin-top:8px">概念：<strong>${esc(current.conceptName)}</strong></p>` : ''}
      <h2 style="margin-top:8px;line-height:1.5">${esc(current.prompt)}</h2>
      ${current.misconception ? `<div class="warn-box">上次错因：${esc(current.misconception)}</div>` : ''}
      ${current.options?.length ? `<div class="opts">${current.options.map((o, i) =>
        `<button type="button" class="btn opt" data-act="answer-opt" data-card="${esc(current.cardId)}" data-opt="${i}">${String.fromCharCode(65 + i)}. ${esc(o)}</button>`
      ).join('')}</div>` : ''}
      <p class="muted" style="margin-top:10px">或直接按回忆程度打分（支持离线暂存）：</p>
      <div class="rates">
        <button type="button" class="btn small" data-act="rate-card" data-card="${esc(current.cardId)}" data-rate="1">1 重练</button>
        <button type="button" class="btn small" data-act="rate-card" data-card="${esc(current.cardId)}" data-rate="2">2 困难</button>
        <button type="button" class="btn small primary" data-act="rate-card" data-card="${esc(current.cardId)}" data-rate="3">3 掌握</button>
        <button type="button" class="btn small" data-act="rate-card" data-card="${esc(current.cardId)}" data-rate="4">4 轻松</button>
      </div>
      ${current.materialId ? `<button type="button" class="btn full" style="margin-top:10px" data-act="open-card-src" data-id="${esc(current.materialId)}" data-page="${current.locator?.page ?? ''}" data-section="${esc(current.locator?.section ?? '')}">回看原出处（${esc(current.materialName || '原资料')} · ${esc(fmtLoc(current.locator))}）</button>` : ''}
    </section>`;
}

function renderCapture() {
  const recent = bundle?.captures ?? [];
  return `
    <section class="card">
      <h3>课堂现场拍板书 / 随手记</h3>
      <p class="muted">拍下板书或补充笔记，自动进入桌面端 SQLite FTS5 知识库，跨设备秒搜可提问。</p>
      <form id="m-capture-form">
        <label class="photo-box">
          📷 点击调用手机相机拍照 / 选图
          <input id="m-photo-input" type="file" accept="image/*" capture="environment" hidden>
          ${capturedImageData ? `<img src="${capturedImageData}" alt="预览">` : ''}
        </label>
        <label>标题<input name="title" placeholder="例如：高数板书 - 泰勒展开余项" maxlength="100"></label>
        <label>所属课程 / 系列<input name="series" value="移动现场采集" maxlength="80"></label>
        <label>随手笔记 / 疑问<textarea name="noteText" rows="3" placeholder="记录公式重点、老师强调的易错点或课后要问的问题…"></textarea></label>
        <button class="btn primary full">保存并同步至知识库</button>
      </form>
    </section>
    <section class="card">
      <h3>最近采集 (${recent.length})</h3>
      ${recent.length ? recent.map(c => `<div style="padding:8px 0;border-bottom:1px solid var(--line)">
        <strong>${esc(c.title)}</strong>
        <p class="muted">${esc(c.noteText || '图片板书记录')}</p>
      </div>`).join('') : '<p class="muted">还没有现场采集记录。</p>'}
    </section>`;
}

function renderSync() {
  const isNative = Boolean(window.KnowFlowAndroid);
  return `
    <section class="card">
      <h3>跨资料毫秒检索</h3>
      <form id="m-search-form" class="row">
        <input id="m-search-q" type="search" placeholder="搜概念 / 中英简称（DP、Heapsort）" style="flex:1;margin:0">
        <button class="btn primary small">搜</button>
      </form>
      <div id="m-search-out" style="margin-top:10px">
        ${searchResult ? (searchResult.results?.length ? searchResult.results.map(r => `
          <div style="padding:8px 0;border-bottom:1px solid var(--line)">
            <div class="row"><strong style="font-size:13px">${esc(r.materialName)} · ${esc(fmtLoc(r.locator))}</strong>
            <button type="button" class="btn small" data-act="open-card-src" data-id="${esc(r.materialId)}" data-page="${r.page ?? ''}" data-section="${esc(r.section ?? '')}">看</button></div>
            <p class="muted">${esc(r.snippet.slice(0, 120))}</p>
          </div>`).join('') : '<p class="muted">未检索到匹配片段。</p>') : '<p class="muted">支持跨 PDF、视频字幕、Markdown 笔记及移动采集板书检索。</p>'}
      </div>
    </section>
    <section class="card">
      <div class="row"><h3>设备配对与端云协同</h3><span class="badge">${isNative ? 'Android 原生容器' : 'Mobile Web'}</span></div>
      <p class="muted">设备名：<strong>${esc(cfg.deviceName)}</strong> · 状态：${cfg.token ? '已绑定令牌' : '同机直连 / 未绑定'}</p>
      <form id="m-pair-form">
        <label>桌面端服务地址（同局域网留空则连当前源）<input name="serverUrl" value="${esc(cfg.serverUrl)}" placeholder="例如：http://192.168.1.8:8787"></label>
        <label>桌面端 6 位配对码<input name="code" inputmode="numeric" maxlength="6" placeholder="在桌面端「多端同步」获取 6 位配对码"></label>
        <label>本机名称<input name="deviceName" value="${esc(cfg.deviceName)}" maxlength="50"></label>
        <div class="row" style="margin-top:10px">
          <button class="btn primary" style="flex:1">配对绑定</button>
          <button type="button" class="btn" data-act="clear-pair">清除绑定</button>
        </div>
      </form>
      <p class="muted" style="margin-top:10px">待回传离线队列：<strong>${pendingOps.length}</strong> 条 · <a href="/">切换至桌面完整版</a></p>
    </section>`;
}

function render() {
  document.querySelectorAll('.m-nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  $('#m-main').innerHTML = tab === 'handoff' ? renderHandoff()
    : tab === 'review' ? renderReview()
      : tab === 'capture' ? renderCapture()
        : renderSync();
  updateHeaderStatus();
  bindForms();
}

async function openPreview({ materialId, kind, page, section }) {
  const dlg = $('#m-preview');
  const mat = (bundle?.materials ?? []).find(m => m.id === materialId);
  const k = kind || mat?.kind || (page ? 'pdf' : 'markdown');
  dlg.innerHTML = `<div class="row" style="margin-bottom:10px"><strong>${esc(mat?.name || '原出处预览')}</strong>
    <button type="button" class="btn small" id="m-close-prev">关闭</button></div><div id="m-prev-body"><p class="muted">加载中…</p></div>`;
  dlg.showModal();
  dlg.querySelector('#m-close-prev').onclick = () => dlg.close();
  const body = dlg.querySelector('#m-prev-body');
  try {
    if (k === 'pdf') {
      const p = Number(page) || 1;
      const res = await fetch(apiBase() + `/api/media/${materialId}/page?n=${p}`, { headers: headers() });
      if (!res.ok) throw new Error('无法加载 PDF 页面（离线时需联网查看高清页图）');
      const url = URL.createObjectURL(await res.blob());
      body.innerHTML = `<div class="row" style="margin-bottom:8px">
        <button type="button" class="btn small" id="m-prev-p" ${p <= 1 ? 'disabled' : ''}>上一页</button>
        <span class="muted">第 ${p} / ${mat?.pages || '?'} 页</span>
        <button type="button" class="btn small" id="m-next-p" ${mat?.pages && p >= mat.pages ? 'disabled' : ''}>下一页</button>
      </div><img src="${url}" alt="PDF 第 ${p} 页">`;
      body.querySelector('#m-prev-p').onclick = () => openPreview({ materialId, kind: 'pdf', page: p - 1 });
      body.querySelector('#m-next-p').onclick = () => openPreview({ materialId, kind: 'pdf', page: p + 1 });
      reportHandoff(materialId, { page: p });
    } else if (k === 'markdown') {
      const data = await apiFetch(`/api/media/${materialId}/content` + (section ? `?section=${encodeURIComponent(section)}` : ''));
      const text = data.section ? data.section.text : data.content;
      body.innerHTML = `<pre style="white-space:pre-wrap;font:inherit;line-height:1.7;margin:0">${esc(text)}</pre>`;
      reportHandoff(materialId, { section: section || data.sections?.[0]?.section });
    } else {
      body.innerHTML = `<p class="muted">视频原件建议在 Wi-Fi 下或桌面端播放，已记录接续位置。</p>`;
    }
  } catch (err) {
    body.innerHTML = `<p class="muted" style="color:var(--danger)">${esc(err.message)}</p>`;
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

function bindForms() {
  const photoInput = $('#m-photo-input');
  if (photoInput) {
    photoInput.onchange = async () => {
      const f = photoInput.files?.[0];
      if (!f) return;
      try {
        capturedImageData = await compressPhoto(f);
        render();
        toast('已拍摄并压缩板书图片，填写说明后点击保存。');
      } catch (e) { toast(e.message, true); }
    };
  }
  const capForm = $('#m-capture-form');
  if (capForm) {
    capForm.onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(capForm);
      const payload = {
        learnerId: getLearner(),
        title: String(fd.get('title') || '').trim(),
        series: String(fd.get('series') || '移动现场采集').trim(),
        noteText: String(fd.get('noteText') || '').trim(),
        imageBase64: capturedImageData
      };
      if (!payload.noteText && !payload.imageBase64) return toast('请先拍一张板书照片或输入笔记文字。', true);
      if (!navigator.onLine) {
        enqueueOp({ type: 'capture', payload });
        capturedImageData = '';
        render();
        return toast('当前离线，采集记录已保存至待同步队列，联网后自动入库。');
      }
      try {
        await apiFetch('/api/sync/capture', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        capturedImageData = '';
        await syncNow(true);
        toast('板书与笔记已入库并建立 FTS5 索引，桌面端立即可检索！');
      } catch (err) { toast(err.message, true); }
    };
  }
  const searchForm = $('#m-search-form');
  if (searchForm) {
    searchForm.onsubmit = async e => {
      e.preventDefault();
      const q = $('#m-search-q').value.trim();
      if (!q) return;
      try {
        searchResult = await apiFetch('/api/search?q=' + encodeURIComponent(q) + '&limit=10');
        render();
      } catch (err) { toast(err.message, true); }
    };
  }
  const pairForm = $('#m-pair-form');
  if (pairForm) {
    pairForm.onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(pairForm);
      cfg.serverUrl = String(fd.get('serverUrl') || '').trim().replace(/\/+$/, '');
      cfg.deviceName = String(fd.get('deviceName') || detectDeviceName()).trim();
      const code = String(fd.get('code') || '').trim();
      saveJson(STORE_CFG, cfg);
      if (!code) {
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
        toast(`配对成功！已绑定设备 ${res.deviceName}`);
        await syncNow(true);
      } catch (err) { toast(err.message, true); }
    };
  }
}

async function submitReviewAction({ cardId, rating, selectedOption }) {
  const card = (bundle?.reviewQueue?.items ?? []).find(c => c.cardId === cardId);
  const op = { type: 'review_submit', cardId, ...(rating ? { rating } : {}), ...(Number.isInteger(selectedOption) ? { selectedOption } : {}) };
  // Optimistically remove from current due head so mobile commuter flow feels instant.
  if (card) {
    const isMiss = rating === 1 || (Number.isInteger(selectedOption) && Number.isInteger(card.answer) && selectedOption !== card.answer);
    card.isDue = isMiss;
    saveJson(STORE_CACHE, bundle);
  }
  enqueueOp(op);
  render();
  if (navigator.onLine) {
    await syncNow(true);
    toast('已记录本次 FSRS 复习并同步回桌面端。');
  } else {
    toast('离线答题已缓存，恢复网络后将自动幂等回传。');
  }
}

document.addEventListener('click', async e => {
  const navBtn = e.target.closest('.m-nav button');
  if (navBtn) { tab = navBtn.dataset.tab; render(); return; }
  if (e.target.id === 'm-profile-btn') {
    toggleLearner();
    await syncNow(true);
    render();
    toast(`已切换至 ${getLearner() === 'peer' ? '档案 B' : '档案 A'}`);
    return;
  }
  if (e.target.id === 'm-sync-btn') { await syncNow(); return; }

  const actEl = e.target.closest('[data-act]');
  if (!actEl) return;
  const act = actEl.dataset.act;
  if (act === 'go-review') { tab = 'review'; render(); }
  else if (act === 'open-handoff' && bundle?.handoff) {
    openPreview({ materialId: bundle.handoff.materialId, kind: bundle.handoff.kind, ...bundle.handoff.locator });
  } else if (act === 'open-mat') {
    openPreview({ materialId: actEl.dataset.id, kind: actEl.dataset.kind, page: 1 });
  } else if (act === 'open-card-src') {
    openPreview({ materialId: actEl.dataset.id, page: actEl.dataset.page ? Number(actEl.dataset.page) : undefined, section: actEl.dataset.section || undefined });
  } else if (act === 'answer-opt') {
    await submitReviewAction({ cardId: actEl.dataset.card, selectedOption: Number(actEl.dataset.opt) });
  } else if (act === 'rate-card') {
    await submitReviewAction({ cardId: actEl.dataset.card, rating: Number(actEl.dataset.rate) });
  } else if (act === 'clear-pair') {
    cfg.token = ''; cfg.deviceId = ''; saveJson(STORE_CFG, cfg); render(); toast('已清除本地设备绑定。');
  }
});

window.addEventListener('online', () => {
  toast('网络已恢复，正在自动回传离线队列…');
  syncNow(true);
});
window.addEventListener('offline', () => {
  updateHeaderStatus();
  toast('已进入离线模式：可继续刷已缓存的 FSRS 复习卡。');
});

render();
syncNow(true);
