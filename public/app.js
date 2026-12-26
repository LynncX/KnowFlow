'use strict';
import { createPractice } from './practice.js';
import { overlayPageText, overlayPageObjects, bindPageSelection } from './page-text.js';
const $ = id => document.getElementById(id);
bindPageSelection($('viewer'), () => active.page);
const storeKey = 'knowflow-v1';
const workspaceKey = 'knowflow-workspace-v1';
function readState(key = storeKey) {
  try { return JSON.parse(localStorage.getItem(key)) ?? {}; }
  catch { return {}; }
}
let saved = readState();
let items = [], selected = new Set(), plan = { steps: [], note: '' };
let active, player, busy = false, aiEnabled = false, pageRequest = 0;
const profileIds = ['background', 'level', 'budget', 'goal'];
for (const id of profileIds) {
  $(id).value = typeof saved[id] === 'string' ? saved[id] : '';
  $(id).addEventListener('input', persist);
}
function persist() {
  saved = { ...Object.fromEntries(profileIds.map(id => [id, $(id).value])), plan, selected: [...selected] };
  try { localStorage.setItem(storeKey, JSON.stringify(saved)); } catch { /* private mode / storage full */ }
}
function profile() {
  return ['background', 'level', 'budget'].map(id => $(id).value.trim()).filter(Boolean).join('\n');
}
function el(tag, content = '') {
  const node = document.createElement(tag);
  node.textContent = content;
  return node;
}
function button(label, action) {
  const b = el('button', label);
  b.type = 'button';
  b.disabled = busy === 'all';
  b.addEventListener('click', action);
  return b;
}
function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}
function provider() {
  const protocol = $('protocol').value;
  if (!protocol) return undefined;
  if (protocol.startsWith('preset:')) return { preset: protocol.slice(7) };
  return { protocol, baseUrl: $('endpoint').value.trim(), model: $('model').value.trim(), apiKey: $('api-key').value.trim() };
}
function aiOptions() {
  return { provider: provider(), textOnly: $('textOnly').checked };
}
function updateModel() {
  const custom = provider();
  $('custom-model').hidden = !custom?.protocol;
  $('endpoint').placeholder = custom?.protocol === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1';
  $('model-label').textContent = custom ? custom.preset || custom.model || '待填写' : aiEnabled ? '服务端默认' : '未配置';
  const ready = custom ? custom.preset || (custom.model && custom.baseUrl && $('endpoint').validity.valid) : aiEnabled;
  $('topic-provider-note').hidden = Boolean(ready);
  $('topic-mode').textContent = $('textOnly').checked ? '当前仅发送文字。' : '同时发送当前页图片或视频帧。';
  for (const control of document.querySelectorAll('[data-ai]')) {
    control.disabled = Boolean(busy) || !ready;
    control.title = ready ? '' : '请在模型设置中选择预设或填写服务地址和模型 ID';
  }
}
$('textOnly').onchange = () => {
  try {
    localStorage.setItem(workspaceKey, JSON.stringify({ ...readState(workspaceKey), textOnly: $('textOnly').checked }));
  } catch { status('仅文字设置当前仅在此页生效。'); }
  updateModel();
};
$('protocol').onchange = () => {
  $('endpoint').value = $('api-key').value = $('model').value = '';
  updateModel();
};
$('endpoint').oninput = () => { $('api-key').value = ''; updateModel(); };
$('model').oninput = updateModel;
function syncButtons() {
  for (const control of document.querySelectorAll('button, input, textarea, select')) {
    control.disabled = Boolean(busy);
  }
  updateModel();
  syncReader();
}
function syncReader() {
  const pdf = active?.item.kind === 'pdf';
  $('prev').disabled = busy === 'all' || !pdf || active.page === 1;
  $('next').disabled = busy === 'all' || !pdf || active.page === active.item.pages;
}
async function request(path, options) {
  const result = await fetch(path, options);
  const data = await result.json().catch(() => null);
  if (!result.ok || data === null) {
    throw Object.assign(new Error(data?.error ?? `请求失败（HTTP ${result.status}）`), { status: result.status });
  }
  return data;
}
const post = (path, data) => request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
async function task(message, work, done, scope = 'all') {
  if (busy) return;
  busy = scope;
  const sync = scope === 'all' ? syncButtons : () => {
    // Keep the viewer and profile fields usable while one answer is being saved.
    for (const id of ['exercise', 'history', 'reviews', 'materials']) $(id).inert = Boolean(busy);
    $('learner').disabled = Boolean(busy);
    updateModel();
  };
  sync();
  status(message);
  try {
    await work();
    status(done);
  } catch (error) {
    status(error.message || '处理失败，请重试。', true);
  } finally {
    busy = false;
    sync();
  }
}
const clock = seconds => {
  const n = Math.floor(seconds);
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
};
const source = item => '/api/media/' + item.id;
const practice = createPractice({
  $, el, button, request, post, task, status, isBusy: () => Boolean(busy), start, closeStudy, clock,
  findItem: id => items.find(item => item.id === id), currentPage: () => active?.page,
  reading: id => active?.item.id === id, aiOptions,
  async refreshLibrary() {
    ({ items } = await request('/api/library'));
    renderLibrary();
  }
});
function attach(item) {
  const input = el('input');
  input.type = 'file';
  input.accept = '.srt,.vtt';
  input.addEventListener('change', () => {
    const file = input.files[0];
    if (!file) return;
    void task('正在读取字幕…', async () => {
      if (file.size > 1024 * 1024) throw new Error('字幕文件不得超过 1 MiB。');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      const updated = await post(source(item) + '/captions', { text });
      items = items.map(i => i.id === updated.id ? updated : i);
      if (active?.item.id === updated.id) { active.item = updated; updateAnchor(); }
      renderLibrary();
    }, '字幕已保存，后续 AI 请求会使用新字幕。');
  }, { once: true });
  input.click();
}
function renderLibrary() {
  const list = $('library');
  list.replaceChildren();
  for (const item of items) {
    const row = el('li'), label = el('label'), check = el('input');
    check.type = 'checkbox';
    check.checked = selected.has(item.id);
    check.addEventListener('change', () => { check.checked ? selected.add(item.id) : selected.delete(item.id); persist(); });
    label.append(check, ` ${item.name} · ${item.kind === 'pdf' ? item.pages + ' 页' : clock(item.duration) + (item.captions ? ' · 有字幕' : ' · 无字幕')}`);
    row.append(label, button('预览', () => start(item, {})));
    if (item.kind === 'pdf') row.append(button('排序练习', () => practice.configure(item)));
    if (item.kind === 'video') row.append(button('导入 / 替换字幕', () => attach(item)));
    row.append(button('删除', () => {
      if (!confirm(`删除《${item.name}》及其索引、字幕和路径条目？已保存的作答将保留，但无法再回看原件。`)) return;
      void task('正在删除…', async () => {
        await request(source(item), { method: 'DELETE' });
        items = items.filter(i => i.id !== item.id);
        selected.delete(item.id);
        if (active?.item.id === item.id) closeStudy();
        plan.steps = plan.steps.filter(step => step.id !== item.id);
        if (!plan.steps.length) plan.note = '';
        persist();
        renderLibrary();
        renderPlan();
        await practice.load();
      }, '资料已删除。');
    }));
    list.append(row);
  }
}
function renderPlan() {
  $('plan-note').textContent = plan.note || (plan.steps.length ? '' : '勾选资料并生成路径后，学习片段会列在这里。');
  $('steps').replaceChildren(...plan.steps.map(step => {
    const li = el('li');
    const location = step.kind === 'pdf' ? `第 ${step.page} 页` : `${clock(step.start)}–${clock(step.end)}`;
    li.append(el('strong', step.title), el('div', `${step.name} · ${location}`), el('div', step.reason),
      button('开始学习', () => {
        const item = items.find(i => i.id === step.id);
        if (item) start(item, step);
      }));
    return li;
  }));
}
function clearTutor() {
  $('answer').replaceChildren();
  $('questions').replaceChildren();
}
function closeStudy() {
  player?.pause();
  active = undefined;
  player = undefined;
  $('study').hidden = true;
  pageRequest++;
  $('viewer').removeAttribute('aria-busy');
  $('viewer').replaceChildren();
  clearTutor();
}
function updateAnchor() {
  if (!active) return;
  const { item, step, page } = active;
  const where = item.kind === 'pdf' ? `第 ${page} / ${item.pages} 页` :
    `当前位置 ${clock(player?.currentTime || 0)}${step.end !== undefined ? ` · 推荐段落 ${clock(step.start)}–${clock(step.end)}` : ''} · ${item.captions ? '画面 + 字幕' : '仅画面'}`;
  $('anchor').textContent = `${item.name} · ${where}`;
}
function showPage(page) {
  active.page = page;
  const token = ++pageRequest, viewer = $('viewer'), image = el('img'), box = el('div'); box.className = 'page-view';
  viewer.setAttribute('aria-busy', 'true');
  image.alt = `PDF 第 ${page} 页`;
  $('pdf-original').href = source(active.item) + '/file#page=' + page;
  image.onload = () => {
    if (token !== pageRequest) return;
    viewer.setAttribute('aria-busy', 'false');
    const current = () => token === pageRequest;
    overlayPageText(box, active.item, page, current)
      .catch(error => console.warn(`第 ${page} 页文字层：` + error.message));
    if (active.item.enhanced) overlayPageObjects(box, active.item, page, current)
      .catch(error => console.warn(`第 ${page} 页增强层：` + error.message));
  };
  image.onerror = () => {
    if (token !== pageRequest) return;
    const message = el('p', '本页预览失败，请重试或打开原 PDF。');
    message.setAttribute('role', 'alert');
    viewer.setAttribute('aria-busy', 'false');
    viewer.replaceChildren(message, button('重试本页', () => showPage(page)));
  };
  box.append(image);
  viewer.replaceChildren(box);
  image.src = source(active.item) + '/page?n=' + page;
  clearTutor();
  updateAnchor();
  syncReader();
}
function start(item, step, reveal = true) {
  $('use-page')?.remove();
  const keepPage = item.kind === 'pdf' && active?.item.id === item.id && active.page === (step.page ?? 1) &&
    $('viewer').querySelector('img');
  player?.pause();
  active = { item, step };
  player = undefined;
  $('study').hidden = false;
  $('study-title').textContent = step.title || '学习预览';
  $('pdf-tools').hidden = item.kind !== 'pdf';
  clearTutor();
  $('question').value = '';
  if (keepPage) active.page = step.page ?? 1;
  else if (item.kind === 'pdf') showPage(step.page ?? 1);
  else {
    pageRequest++;
    $('viewer').removeAttribute('aria-busy');
    const video = el('video');
    player = video;
    video.controls = true;
    video.preload = 'metadata';
    video.addEventListener('loadedmetadata', () => {
      if (player !== video) return;
      if (step.start !== undefined) video.currentTime = step.start;
      updateAnchor();
    }, { once: true });
    video.addEventListener('timeupdate', () => { if (player === video) updateAnchor(); });
    video.addEventListener('error', () => { if (player === video) status('视频加载失败，请确认浏览器支持资料的编码。', true); });
    video.src = source(item) + '/file';
    $('viewer').replaceChildren(video);
    updateAnchor();
    syncReader();
  }
  if (reveal) {
    $('study-title').focus({ preventScroll: true });
    $('study').scrollIntoView({ block: 'start' });
  }
}
$('prev').onclick = () => showPage(active.page - 1);
$('next').onclick = () => showPage(active.page + 1);
async function importMedia(file) {
  const path = file ? '/api/media?name=' + encodeURIComponent(file.name) : '/api/media/sample';
  const item = await request(path, { method: 'POST', body: file });
  if (!items.some(i => i.id === item.id)) items.push(item);
  selected.add(item.id);
  $('file').value = '';
  persist();
  renderLibrary();
  if (item.suggestedPages?.definition || item.suggestedPages?.exchange) await practice.configure(item);
  else start(item, {});
}
$('upload').onsubmit = event => {
  event.preventDefault();
  const file = $('file').files[0];
  if (file) void task('正在导入与建立索引…', () => importMedia(file), '资料已导入并自动勾选。');
};
$('sample').onclick = () => void task('正在导入示例课件…', () => importMedia(), '请核对示例中的两处讲解后开始练习。');
$('plan-form').onsubmit = event => {
  event.preventDefault();
  void task('AI 正在分析资料并生成路径。视频和扫描件可能较慢…', async () => {
    plan = await post('/api/plan', { ...aiOptions(), ids: [...selected], profile: profile(), goal: $('goal').value });
    persist();
    renderPlan();
  }, '已更新推荐路径，请查看下方结果。');
};
function context() {
  if (!active) throw new Error('请先打开一个学习片段。');
  if (player && (player.readyState < 1 || player.seeking)) throw new Error('视频尚未完成定位，请稍后重试。');
  player?.pause();
  const time = player?.currentTime;
  return { ...aiOptions(), id: active.item.id, page: active.page, time, profile: profile(), goal: $('goal').value,
    at: active.item.kind === 'pdf' ? `第 ${active.page} 页` : clock(time) };
}
$('topic-existing').onchange = () => {
  const existing = Boolean($('topic-existing').value);
  $('topic-name').hidden = existing;
  $('topic-title').required = !existing;
  $('create-topic').textContent = existing ? '再次诊断' : '生成诊断题';
};
$('custom-topic').onsubmit = event => {
  event.preventDefault();
  void task('正在根据原课生成诊断题…', async () => {
    const { id, page, time, provider, textOnly } = context();
    const skill = $('topic-existing').value;
    const session = await post('/api/topics', { id, page, time, provider, textOnly, learner: practice.learner(),
      ...(skill ? { skill } : { title: $('topic-title').value }) });
    $('topic-title').value = '';
    await practice.accept(session);
  }, '题目已保存，提交后按作答情况继续。');
};
$('ask-form').onsubmit = event => {
  event.preventDefault();
  void task('AI 正在回答…', async () => {
    const input = context();
    const result = await post('/api/ask', { ...input, question: $('question').value });
    $('answer').textContent = `依据位置：${input.at}\n${result.answer}`;
  }, '回答已生成。');
};
$('quiz').onclick = () => void task('AI 正在出题…', async () => {
  const result = await post('/api/quiz', { ...context(), learner: practice.learner() });
  $('questions').textContent = result.insufficient || '';
  if (!result.insufficient) await practice.accept(result);
}, '检测题已更新。');
function openTopicSource() {
  const params = new URLSearchParams(location.search);
  const item = items.find(i => i.id === params.get('source'));
  const pdf = item?.kind === 'pdf';
  const value = params.get(pdf ? 'page' : 'time');
  const position = Number(value);
  window.history.replaceState(null, '', location.pathname);
  if (!item || !value?.trim() || !Number.isFinite(position) || (pdf
    ? !Number.isInteger(position) || position < 1 || position > item.pages
    : position < 0 || position > item.duration)) {
    return status('原资料或位置已失效，请在资料库重新选择。', true);
  }
  start(item, pdf ? { page: position } : { start: position }, false);
  $('custom-topic').scrollIntoView({ block: 'center' });
  $('topic-title').focus({ preventScroll: true });
}
void task('正在加载资料库…', async () => {
  const library = await request('/api/library');
  ({ items, aiEnabled } = library);
  for (const { name, model } of library.presets ?? []) {
    $('protocol').add(new Option(name + ' · ' + model, 'preset:' + name));
  }
  const prefs = readState(workspaceKey);
  const params = new URLSearchParams(location.search);
  const manual = params.get('configure');
  $('textOnly').checked = prefs.textOnly === true || params.get('textOnly') === '1';
  if (manual === 'openai' || manual === 'anthropic') {
    // A manual endpoint and its credentials stay in the page where they were entered.
    $('protocol').value = manual;
  } else if (prefs.preset) {
    if (!library.presets?.some(p => p.name === prefs.preset)) {
      $('protocol').add(new Option('预设已失效，请重新选择', 'preset:' + prefs.preset));
    }
    $('protocol').value = 'preset:' + prefs.preset;
  }
  const has = id => items.some(i => i.id === id);
  selected = new Set(Array.isArray(saved.selected) ? saved.selected.filter(has) : items.map(i => i.id));
  if (Array.isArray(saved.plan?.steps)) plan = { ...saved.plan, steps: saved.plan.steps.filter(s => s && has(s.id)) };
  renderLibrary();
  renderPlan();
  $('goals').open = aiEnabled || Boolean(plan.steps.length);
  $('model-settings').open = !aiEnabled || Boolean(provider());
  await practice.load();
}, '资料库已加载。').then(() => {
  if (location.hash === '#custom-topic' && !$('status').classList.contains('error')) openTopicSource();
  if ($('status').classList.contains('error')) return;
  if (provider()?.protocol) status('手动填写的连接仅在原页有效。请重新配置模型后再生成题目。');
  else if (!aiEnabled && !provider()) status('离线可导入课件、完成排序练习并回看原页。使用 AI 前请在模型设置中选择连接方式。');
});
