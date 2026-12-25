'use strict';
const $ = id => document.getElementById(id);
const storeKey = 'knowflow-v1';
function readState() {
  try { return JSON.parse(localStorage.getItem(storeKey)) ?? {}; }
  catch { return {}; }
}
let saved = readState();
let items = [], selected = new Set(), plan = { steps: [], note: '' };
let active, player, busy = false, aiEnabled = false;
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
function updateModel() {
  const custom = provider();
  $('custom-model').hidden = !custom?.protocol;
  $('endpoint').placeholder = custom?.protocol === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1';
  $('model-label').textContent = custom ? custom.preset || custom.model || '待填写' : aiEnabled ? '服务端默认' : '未配置';
  $('generate').title = aiEnabled || custom ? '' : '请先配置模型';
  syncButtons();
}
$('protocol').onchange = () => {
  $('endpoint').value = $('api-key').value = $('model').value = '';
  updateModel();
};
$('endpoint').oninput = () => { $('api-key').value = ''; };
$('model').oninput = updateModel;
function syncButtons() {
  for (const control of document.querySelectorAll('button, input, textarea, select')) {
    control.disabled = busy || (control.hasAttribute('data-ai') && !aiEnabled && !provider());
  }
  const pdf = active?.item.kind === 'pdf';
  $('prev').disabled = busy || !pdf || active.page === 1;
  $('next').disabled = busy || !pdf || active.page === active.item.pages;
}
async function request(path, options) {
  const result = await fetch(path, options);
  const data = await result.json().catch(() => null);
  if (!result.ok || data === null) throw new Error(data?.error ?? `请求失败（HTTP ${result.status}）`);
  return data;
}
const post = (path, data) => request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
async function task(message, work, done) {
  if (busy) return;
  busy = true;
  syncButtons();
  status(message);
  try {
    await work();
    status(done);
  } catch (error) {
    status(error.message || '处理失败，请重试。', true);
  } finally {
    busy = false;
    syncButtons();
  }
}
const clock = seconds => {
  const n = Math.floor(seconds);
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
};
const source = item => '/api/media/' + item.id;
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
  if (!items.length) list.append(el('li', '尚未导入资料。'));
  for (const item of items) {
    const row = el('li'), label = el('label'), check = el('input');
    check.type = 'checkbox';
    check.checked = selected.has(item.id);
    check.addEventListener('change', () => { check.checked ? selected.add(item.id) : selected.delete(item.id); persist(); });
    label.append(check, ` ${item.name} · ${item.kind === 'pdf' ? item.pages + ' 页' : clock(item.duration) + (item.captions ? ' · 有字幕' : ' · 无字幕')}`);
    row.append(label, button('预览', () => start(item, {})));
    if (item.kind === 'video') row.append(button('导入 / 替换字幕', () => attach(item)));
    row.append(button('删除', () => {
      if (!confirm(`删除《${item.name}》及其索引、字幕和路径条目？`)) return;
      void task('正在删除…', async () => {
        await request(source(item), { method: 'DELETE' });
        items = items.filter(i => i.id !== item.id);
        selected.delete(item.id);
        if (active?.item.id === item.id) {
          active = undefined; player = undefined;
          $('study').hidden = true;
          $('viewer').replaceChildren();
          clearTutor();
        }
        plan.steps = plan.steps.filter(step => step.id !== item.id);
        if (!plan.steps.length) plan.note = '';
        persist();
        renderLibrary();
        renderPlan();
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
function updateAnchor() {
  if (!active) return;
  const { item, step, page } = active;
  const where = item.kind === 'pdf' ? `第 ${page} / ${item.pages} 页` :
    `当前位置 ${clock(player?.currentTime || 0)}${step.end !== undefined ? ` · 推荐段落 ${clock(step.start)}–${clock(step.end)}` : ''} · ${item.captions ? '画面 + 字幕' : '仅画面'}`;
  $('anchor').textContent = `${item.name} · ${where}`;
}
function showPage(page) {
  active.page = page;
  const image = el('img');
  image.alt = `PDF 第 ${page} 页`;
  image.src = source(active.item) + '/page?n=' + page;
  $('pdf-original').href = source(active.item) + '/file#page=' + page;
  image.onerror = () => { if (image.isConnected) status('PDF 页预览失败；可尝试打开原 PDF。', true); };
  $('viewer').replaceChildren(image);
  clearTutor();
  updateAnchor();
  syncButtons();
}
function start(item, step) {
  active = { item, step };
  player = undefined;
  $('study').hidden = false;
  $('study-title').textContent = step.title || '学习预览';
  $('pdf-tools').hidden = item.kind !== 'pdf';
  clearTutor();
  $('question').value = '';
  if (item.kind === 'pdf') showPage(step.page ?? 1);
  else {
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
    syncButtons();
  }
  $('study-title').focus();
}
$('prev').onclick = () => showPage(active.page - 1);
$('next').onclick = () => showPage(active.page + 1);
$('upload').onsubmit = event => {
  event.preventDefault();
  const file = $('file').files[0];
  if (!file) return;
  void task('正在导入与建立索引…', async () => {
    const item = await request('/api/media?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
    items.push(item);
    selected.add(item.id);
    $('file').value = '';
    persist();
    renderLibrary();
  }, '资料已导入并自动勾选。');
};
$('plan-form').onsubmit = event => {
  event.preventDefault();
  void task('AI 正在分析资料并生成路径。视频和扫描件可能较慢…', async () => {
    plan = await post('/api/plan', { provider: provider(), ids: [...selected], profile: profile(), goal: $('goal').value });
    persist();
    renderPlan();
  }, '已更新推荐路径，请查看下方结果。');
};
function context() {
  if (!active) throw new Error('请先打开一个学习片段。');
  if (player && (player.readyState < 1 || player.seeking)) throw new Error('视频尚未完成定位，请稍后重试。');
  player?.pause();
  const time = player?.currentTime;
  return { provider: provider(), id: active.item.id, page: active.page, time, profile: profile(), goal: $('goal').value,
    at: active.item.kind === 'pdf' ? `第 ${active.page} 页` : clock(time) };
}
$('ask-form').onsubmit = event => {
  event.preventDefault();
  void task('AI 正在回答…', async () => {
    const input = context();
    const result = await post('/api/ask', { ...input, question: $('question').value });
    $('answer').textContent = `依据位置：${input.at}\n${result.answer}`;
  }, '回答已生成。');
};
function renderQuiz(data, at) {
  const panel = $('questions');
  panel.replaceChildren(el('h3', '检测题 · ' + at));
  if (data.insufficient) { panel.append(el('p', data.insufficient)); return; }
  const form = el('form'), results = el('p');
  const groups = data.questions.map((q, i) => {
    const field = el('fieldset');
    field.append(el('legend', `第 ${i + 1} 题：${q.prompt}`));
    const options = q.options.map((option, j) => {
      const label = el('label'), radio = el('input');
      radio.type = 'radio'; radio.name = 'q' + i; radio.required = true;
      label.append(radio, ' ' + option);
      field.append(label);
      return radio;
    });
    const feedback = el('p');
    field.append(feedback);
    form.append(field);
    return { q, options, feedback };
  });
  form.append(el('button', '判题'), results);
  form.onsubmit = event => {
    event.preventDefault();
    let score = 0;
    for (const { q, options, feedback } of groups) {
      const correct = options[q.answer].checked;
      if (correct) score++;
      feedback.textContent = `${correct ? '正确' : '错误'} · 正确答案：${q.options[q.answer]}\n${q.explanation}`;
    }
    results.textContent = `答对 ${score} / ${groups.length} 题。`;
  };
  panel.append(form);
}
$('quiz').onclick = () => void task('AI 正在出题…', async () => {
  const input = context();
  renderQuiz(await post('/api/quiz', input), input.at);
}, '已更新检测题区域。');
void task('正在加载资料库…', async () => {
  const library = await request('/api/library');
  ({ items, aiEnabled } = library);
  for (const { name, model } of library.presets) {
    $('protocol').add(new Option(name + ' · ' + model, 'preset:' + name));
  }
  const has = id => items.some(i => i.id === id);
  selected = new Set(Array.isArray(saved.selected) ? saved.selected.filter(has) : items.map(i => i.id));
  if (Array.isArray(saved.plan?.steps)) plan = { ...saved.plan, steps: saved.plan.steps.filter(s => s && has(s.id)) };
  renderLibrary();
  renderPlan();
  $('model-settings').open = !aiEnabled;
  updateModel();
}, '资料库已加载。').then(() => {
  if (!aiEnabled && !$('status').classList.contains('error')) status('可直接导入和预览；使用 AI 前请选择模型连接方式。');
});
