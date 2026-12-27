import { watchReviews } from './skill-reminders.js'
import { bindPageSelection, overlayPageText, overlayPageObjects } from './page-text.js'
import { createKnowledgeHub, getActiveLearnerId } from './knowledge-hub.js'
import { mountRootLocus } from './root-locus.mjs'
let scanRequest = 0

const $ = s => document.querySelector(s)
const paths = {
 home:'M3 10 12 3l9 7v10H3z M9 20v-7h6v7',
 grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
 folder:'M3 5h7l2 3h9v12H3z M3 11h18',
 path:'M9 6h8a3 3 0 0 1 0 6H7a3 3 0 0 0 0 6h8 M9 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0 M21 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
 review:'M3 11a9 9 0 1 1 2 7 M3 4v7h6 M12 7v6l3 2',
 star:'M10 3Q11 12 19 13Q11 14 10 22Q9 14 1 13Q9 12 10 3Z M19 2v6m-3-3h6',
 save:'M5 4Q5 3 7 3h10q2 0 2 2v16l-7-5-7 5z',
 search:'M17 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0M16 16l5 5',
 plus:'M5 12h14M12 5v14', close:'M6 6l12 12M18 6 6 18',
 right:'M9 6l6 6-6 6', down:'M6 9l6 6 6-6', arrow:'M4 12h16m-6-6 6 6-6 6',
 play:'M6 4v16l14-8z',pause:'M7 5h3v14H7zM15 5h3v14h-3z',
 video:'M3 5h18v14H3z M10 9l5 3-5 3z',
 pdf:'M5 3h9l5 5v13H5z M14 3v6h5M9 13h6m-6 4h4',
 time:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
 check:'M4 12l5 5L20 6',menu:'M3 6h18M3 12h18M3 18h18',
 bell:'M3 17h18q-2-2-2-7a7 7 0 0 0-14 0q0 5-2 7M10 20q2 3 4 0',
 chart:'M5 20v-7m7 7V4m7 16V9',
 layers:'M2 8l10-5 10 5-10 5z M2 12l10 5 10-5M2 16l10 5 10-5',
 settings:'M4 7h4m5 0h7M4 17h8m5 0h3M13 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
 more:'M5 12h.5m6.5 0h.5m6.5 0h.5',
 layout:'M3 4h18v16H3z M9 4v16'
}
function ic(name,size=19,fill=false){
 return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill?'currentColor':'none'}" stroke="currentColor" stroke-width="${name==='more'?3:1.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`
}
const logo = `<img src="mark.svg" width="36" height="37" alt="">`
const esc = s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
const btn=(a,t,c='',label='')=>`<button type="button" data-a="${a}" class="${c}" ${label?'title="'+label+'" aria-label="'+label+'"':''}>${t}</button>`
function waves(){
 let lines='',stars=''
 for(let j=0;j<102;j++){
  const t=j/101
  lines+=`<path d="M100 ${196+90*t} C310 ${345-220*t} 355 ${-70+480*t} ${470+140*t} ${115+80*t+40*Math.sin(t*5)} C650 ${290-400*t} ${640+180*t} ${-70+460*t} 850 ${100+120*Math.sin(t*6)}" opacity="${.28+.48*Math.pow(Math.cos(t*9),2)}"/>`
 }
 for(let j=1;j<160;j++)stars+=`<circle cx="${270+j*137%540}" cy="${j*j*17%301}" r="${j%9===0?1.6:.7}" opacity="${.12+j%7/10}"/>`
 return `<svg class="waves" viewBox="0 0 800 300" preserveAspectRatio="none"><defs>
 <linearGradient id="s"><stop stop-color="#606cff" stop-opacity="0"/><stop offset=".35" stop-color="#8b83ff"/><stop offset=".55" stop-color="#ffd2ff"/><stop offset=".75" stop-color="#91ecff"/><stop offset="1" stop-color="#aca1ff"/></linearGradient>
 </defs><g fill="#fff">${stars}</g><g fill="none" transform="translate(20 300) scale(1 -.92)" stroke="url(#s)" opacity=".38" stroke-width=".75">${lines}</g><g fill="none" stroke="url(#s)" stroke-width=".95">${lines}</g></svg>`
}
function art(i, kind){
 let shapes=''
 for(let j=0;j<30;j++){
 const r=j*6
 shapes+=i%3===0?`<ellipse rx="32" ry="12" transform="rotate(${r}) translate(10 0)"/>`:i%3===1?`<rect width="43" height="43" rx="6" transform="translate(-21 ${-35+j}) rotate(${j*2} 21 21)"/>`:`<ellipse rx="36" ry="17" transform="rotate(-32) translate(0 ${j-15}) rotate(${j*3})"/>`
 }
 return `<span class="cover c${i%4}"><svg viewBox="0 0 124 84"><g transform="translate(62 42)" stroke="white" stroke-width=".65" opacity=".83" fill="none">${shapes}</g></svg>${ic(kind,15)}</span>`
}

// Persistent material, dialogue and test records live on the server.
// Only drafts, selections and reading positions belong to this browser.
const storageKey = 'knowflow-workspace-v1'
let prefs = {}
try { prefs = JSON.parse(localStorage.getItem(storageKey)) || {} } catch {}
prefs.positions ??= {}
prefs.completed ??= {}
const save = () => {
  try { localStorage.setItem(storageKey, JSON.stringify(prefs)) }
  catch { status('浏览器无法保存当前位置和草稿。', true) }
}
let library, historyData, selected, route = 'home', busy = false, current, activeQuiz
let tab = 'chat', results = [], scope = '', filter = '', planId = prefs.planId
const item = id => library.items.find(i => i.id === id)
const plan = () => historyData.plans.find(p => p.uuid === planId) || historyData.plans[0]
const source = id => '/api/media/' + id
const clock = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
const where = x => x.page ? '第 ' + x.page + (x.endPage > x.page ? '–' + x.endPage : '') + ' 页'
  : x.section ? '笔记 ' + x.section
  : x.end ? clock(x.start) + '–' + clock(x.end) : clock(x.time || x.start || 0)
const date = x => new Date(x.createdAt).toLocaleString('zh-CN')
const link = (a, text, icon = 'right') => btn(a, text + ic(icon, 16), 'cite')
const sections = { home:['home','学习首页'], library:['folder','资料库'], path:['path','学习路径'],
  memory:['layers','智能复习'], quizzes:['review','测验记录'], questions:['star','问答记录'] }
const protocol = $('#connection')
const realReview = document.createElement('section')
const refreshReviews = watchReviews(realReview, '知识点练习')
let hub
function provider() {
  if (!protocol.value) return undefined
  if (protocol.value.startsWith('preset:')) return { preset: protocol.value.slice(7) }
  return { protocol:protocol.value, model:$('#model').value.trim(), baseUrl:$('#endpoint').value.trim(), apiKey:$('#key').value.trim() }
}
function updateConnection() {
  $('#custom').hidden = !provider()?.protocol
  $('#endpoint').placeholder = protocol.value === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1'
  prefs.preset = provider()?.preset
  prefs.textOnly = $('#textOnly').checked
  prefs.useHistory = $("#useHistory").checked
  save()
  $('#connectionName').textContent = provider()?.preset || provider()?.model || (protocol.value ? '自定义模型' : library.aiEnabled ? '服务端默认' : '配置模型')
}
function configure() {
  protocol.add(new Option(library.aiEnabled ? '服务端默认' : '未配置默认模型', ''))
  for (const p of library.presets) protocol.add(new Option(p.name + ' · ' + p.model, 'preset:' + p.name))
  protocol.add(new Option('自定义 · OpenAI Compatible', 'openai'))
  protocol.add(new Option('自定义 · Anthropic Compatible', 'anthropic'))
  if (library.presets.some(p => p.name === prefs.preset)) protocol.value = 'preset:' + prefs.preset
  $('#textOnly').checked = !!prefs.textOnly
  $("#useHistory").checked = prefs.useHistory !== false
  protocol.onchange = () => {
    $('#endpoint').value = $('#key').value = $('#model').value = ''
    updateConnection()
  }
  $('#endpoint').oninput = () => { $('#key').value = '' }
  $('#model').oninput = $('#textOnly').onchange = $("#useHistory").onchange = updateConnection
}
function status(text = '', error = false) {
  const node = $('#viewer').open ? $('#notice') : $('#status')
  node.textContent = text
  node.className = error ? 'error' : ''
}
async function request(path, options) {
  const response = await fetch(path, options)
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw Error(data?.error || '请求失败：' + response.status)
  return data
}
const post = (path, data) => request('/api/' + path, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) })
async function run(message, work) {
  if (busy) return status('请等待当前任务完成。', true)
  busy = true
  document.body.classList.add('busy')
  status(message)
  try {
    const result = await work()
    status(result || '')
  } catch (error) { status(error.message, true) }
  finally { busy = false; document.body.classList.remove('busy') }
}
function context() {
  if (!provider() && !library.aiEnabled || provider()?.protocol && (!provider().baseUrl || !provider().model)) {
    $('#settings').showModal()
    throw Error('请先选择模型，再重试。')
  }
  return { ids:[...selected], goal:prefs.goal || '', profile:prefs.profile || '', learnerId:getActiveLearnerId(), provider:provider(), textOnly:prefs.textOnly, useHistory:prefs.useHistory }
}
function shell() {
  const due = hub?.getDueCount?.() || 0
  $('aside').innerHTML = '<div class="brand">' + logo + 'KnowFlow</div><small>我的空间</small>' +
    Object.entries(sections).map(([key, [icon, title]]) => btn('go:' + key, ic(icon) + title + (key === 'memory' && due ? '<em>' + due + '</em>' : ''), route === key ? 'on' : '')).join('') +
    '<div class="foot">' + btn('settings', ic('settings') + '<span id="connectionName"></span>') +
    '<button type="button" data-kf="open-sync">' + ic('layers') + 'Android 协同</button>' +
    '<a href="/mobile" target="_blank" rel="noopener">移动端视图 /mobile ↗</a>' +
    '<a href="/demo">体验旧版演示 ↗</a></div>'
  $('header').innerHTML = '<div class="flex">' + btn('menu', ic('menu'), 'mobile','菜单') +
    '<h1>' + sections[route][1] + '</h1></div><div class="flex tools">' +
    '<button type="button" data-kf="open-search" class="search" title="全局跨资料检索 (Ctrl K)" aria-label="全局检索">' + ic('search') + '<span>跨资料检索</span><kbd>Ctrl K</kbd></button>' +
    btn('settings', ic('settings'), 'bookmark','模型设置') +
    btn('import',ic('plus') + '<span>导入资料</span>','primary','导入资料') + '</div>'
  updateConnection()
}
function banner() {
  const last = item(prefs.last)
  const step = plan()?.steps.find((s, i) => item(s.id) && !prefs.completed[plan().uuid + i])
  const target = last || item(step?.id)
  const heading = last?.name || step?.title || (library.items.length ? '今天想学会什么？' : '从你的第一份资料开始')
  const caption = last ? where(prefs.positions[last.id]) : step ? where(step) : '从教材和课程中找到适合你的学习片段'
  const action = last ? 'open:' + last.id : step ? 'step:' + plan().steps.indexOf(step) : library.items.length ? 'go:library' : 'import'
  return '<section class="hero">' + waves() + '<div class="heroText"><span class="badge">' +
    ic(target?.kind || 'star',16) + (last ? '上次学到' : step ? '推荐片段' : '知序 · KnowFlow') + '</span><h2>' +
    esc(heading) + '</h2><p>' + caption + '</p>' +
    btn(action,ic(target ? 'play' : 'plus',16) + (last ? '继续学习' : step ? '开始学习' : library.items.length ? '选择资料' : '导入资料'), 'white') + '</div></section>'
}
function planner() {
  return '<section class="panel planner"><h3 class="flex">' + ic('star') + '规划学习</h3>' +
    '<label>学习目标<textarea id="goal" maxlength="2000" rows="3" placeholder="例如：我想理解零点对系统稳定性的影响，先看直观解释，再做题。">' + esc(prefs.goal || '') + '</textarea></label>' +
    '<label>基础和限制<textarea id="profile" maxlength="2000" placeholder="已学过什么？哪里卡住了？有多少时间？">' + esc(prefs.profile || '') + '</textarea></label>' +
    '<div class="flex spread">' + link('go:library', '已选 <span id="chosen">' + selected.size + '</span> 份资料') +
    btn('generate','生成路径' + ic('arrow',16),'primary') + '</div>' +
    (hub ? hub.renderAdaptiveWidget(prefs.goal || '', selected) : '') + '</section>'
}
function progress(i) {
  const s = i.indexStatus
  if (!s) return ''
  if (s.error) return '<small class="error">' + s.done + '/' + s.total + ' · ' + esc(s.error) + '</small>'
  if (!s.total) return ''
  return '<small>' + (s.done >= s.total ? '已索引' : '索引 ' + s.done + '/' + s.total +
    ' <progress value="' + s.done + '" max="' + s.total + '"></progress>') + '</small>'
}
function material(i, n) {
  const pdf = i.kind === 'pdf', md = i.kind === 'markdown'
  const metaText = pdf ? i.pages + ' 页' : md ? (i.sections || i.chunks || 1) + ' 节笔记' : clock(i.duration) + (i.captions ? ' · 有字幕' : ' · 无字幕')
  return '<div class="row material"><input type="checkbox" data-select="' + i.id + '" aria-label="选入路径 ' + esc(i.name) + '" ' +
    (selected.has(i.id) ? 'checked' : '') + '>' + btn('open:' + i.id, art(n, md ? 'pdf' : i.kind) +
    '<div class="desc"><strong>' + esc(i.name) + '</strong><p>' + esc(i.series || (pdf ? 'PDF' : md ? 'Markdown 笔记' : '视频')) +
    ' · ' + metaText +
    '</p><span id="progress-' + i.id + '">' + progress(i) + '</span></div>', 'lesson') +
    (!pdf && !md ? btn('subtitle:' + i.id,'字幕','quiet','导入或替换字幕') : '') + btn('delete:' + i.id,ic('close',16),'quiet','删除资料') + '</div>'
}
function materials() {
  const groups = [...new Set(library.items.map(i => i.series).filter(Boolean))]
  return '<section class="panel"><div class="flex spread wrap"><h3>学习资料 <small>' + library.items.length + '</small></h3>' +
    '<div class="flex">' + link('all','全选当前','check') + btn('none','清空选择','quiet') + '</div></div>' +
    '<div class="filters"><input type="search" id="filter" placeholder="搜索文件名" value="' + esc(filter) + '">' +
    '<select id="scope" aria-label="筛选系列"><option value="">全部系列</option>' + groups.map(g => '<option ' +
    (scope === g ? 'selected' : '') + '>' + esc(g) + '</option>').join('') + '</select></div><div id="list">' + rows() + '</div></section>'
}
const visible = () => library.items.filter(i => (!scope || i.series === scope) && i.name.toLowerCase().includes(filter.toLowerCase()))
function rows() {
  return visible().map(material).join('') || '<p class="blank">' + (library.items.length ? '没有匹配的资料' : '还没有资料。可以一次选择多节课程视频。') + '</p>'
}
function pathPanel() {
  const p = plan()
  if (!p) return '<section class="panel assistant"><h3>你的学习路径</h3><p>选择资料，填写目标和基础，生成带页码或时间段的学习建议。</p>' +
    link('go:library','选择资料') + '</section>'
  return '<section class="panel"><div class="flex spread wrap"><h3>推荐片段 <small>' + p.steps.length + '</small></h3>' +
    link('go:library','调整资料','settings') + '</div><p class="summary">' + esc(p.goal) + '</p>' +
    (p.note ? '<p class="summary">' + esc(p.note) + '</p>' : '') +
    p.steps.map((s, n) => {
      const done = prefs.completed[p.uuid + n]
      return '<div class="row"><div class="stepNum">' + String(n + 1).padStart(2, '0') + '</div><div class="stepBody">' +
        '<strong>' + esc(s.title) + '</strong><p>' + esc(s.reason) + '</p><small>' + esc(s.name) + '</small><div>' +
        (item(s.id) ? link('step:' + n, where(s) + ' · 开始学习','play') : '资料已删除') + '</div></div>' +
        btn('done:' + n, done ? ic('check',15) : '', 'circle' + (done ? ' done' : ''), done ? '撤销完成' : '标为已学') + '</div>'
    }).join('') + '</section>'
}
function planList() {
  return '<section class="panel"><h3>历史路径</h3>' + historyData.plans.map(p =>
    btn('plan:' + p.uuid, '<span class="desc"><strong>' + esc(p.goal || '学习路径') + '</strong><small>' + date(p) + '</small></span>',
      'source ' + (plan() === p ? 'on' : ''))).join('') + '</section>'
}
function review() {
  const count = historyData.attempts.reduce((sum,a) => sum + a.total, 0)
  return '<section class="panel recall"><h3>随堂测验</h3><div class="count"><b>' + count + '</b>题已作答</div>' +
    '<p>' + historyData.attempts.length + ' 次答题记录</p>' + btn('go:quizzes','查看记录 ' + ic('arrow',16),'outline') +
    '<div class="cards"><div>' + ic('review',32) + '</div></div></section>'
}
function records() {
  const quizzes = route === 'quizzes'
  const entries = quizzes ? historyData.quizzes.filter(q => q.questions?.length) : historyData.questions
  return '<section class="panel">' + (entries.length ? entries.map(q => {
    const title = item(q.id)?.name || '资料已删除'
    const actions = item(q.id) ? link('record:' + q.uuid,esc(title) + ' · ' + where(q)) : title
    const attempts = historyData.attempts.filter(a => a.quizId === q.uuid)
    return '<article><small>' + date(q) + '</small><h3>' + esc(quizzes ? q.questions?.[0]?.prompt || q.insufficient : q.question) +
      '</h3>' + (quizzes ? attempts.map(a => btn('attempt:' + a.uuid,date(a) + ' · ' + a.score + '/' + a.total,'outline')).join('') +
      (q.questions ? btn('record:' + q.uuid,attempts.length ? '再做一次' : '继续答题','primary') : '') : ('<p class="prose">' + (q.answerHtml || esc(q.answer)) + '</p>' + renderBlocks(q))) +
      '<div>' + actions + '</div></article>'
  }).join('') : '<p class="blank">在阅读或播放时点击「' + (quizzes ? '出题' : '提问') + '」，记录将保存在这里。</p>') + '</section>'
}
function render() {
  shell()
  const grid = (left, right) => '<div class="layout"><div class="rail">' + left + '</div><div class="rail">' + right + '</div></div>'
  $('#page').innerHTML = route === 'home' ? grid(banner() + pathPanel(), (hub ? hub.renderHomeSummaryCard() : '') + planner() + review()) :
    route === 'library' ? grid(materials(),planner()) :
    route === 'path' ? grid(pathPanel(),planner() + planList()) :
    route === 'memory' ? (hub ? hub.renderMemoryPage() : '') : records()
  if (route === 'home') $('#page .hero').after(realReview)
  for (const key of ['goal','profile']) if ($('#' + key)) $('#' + key).oninput = e => { prefs[key] = e.target.value; save() }
  if ($('#filter')) {
    $('#filter').oninput = e => { filter = e.target.value; $('#list').innerHTML = rows() }
    $('#scope').onchange = e => { scope = e.target.value; $('#list').innerHTML = rows() }
  }
}

function rememberSelection() {
  prefs.selected = [...selected]
  save()
  if ($('#chosen')) $('#chosen').textContent = selected.size
}
function sendFile(file, series, label) {
  return new Promise((resolve,reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST','/api/media?' + new URLSearchParams({name:file.name,series}))
    xhr.responseType = 'json'
    xhr.upload.onprogress = e => status(label + ' · ' + Math.floor(e.loaded / file.size * 100) + '%')
    xhr.upload.onload = () => status(label + ' · 正在解析…')
    xhr.onload = () => xhr.status === 201 ? resolve(xhr.response) : reject(Error(xhr.response?.error || '上传失败 ' + xhr.status))
    xhr.onerror = () => reject(Error('上传中断，请检查本地服务。'))
    xhr.send(file)
  })
}
async function captions(id,file) {
  if (file.size > 1024 * 1024) throw Error('字幕超过 1 MiB')
  const text = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
  const updated = await post('media/' + id + '/captions',{text})
  Object.assign(item(id),updated)
}
for (const input of [$('#files'),$('#folder')]) input.onchange = () => {
  const all = [...input.files]
  input.value = ''
  if (!all.length) return
  $('#picker').close()
  run('准备导入…', async () => {
    const files = all.filter(f => /\.(pdf|mp4|webm|m4v|mov|md|txt)$/i.test(f.name))
      .sort((a,b) => a.name.localeCompare(b.name,'zh-CN',{numeric:true}))
    if (!files.length) throw Error('没有找到支持的资料。为已有视频添加字幕请点击资料库中的「字幕」。')
    const stem = f => (f.webkitRelativePath || f.name).replace(/\.[^.]+$/, '')
    const subs = new Map(all.filter(f => /\.(vtt|srt)$/i.test(f.name)).map(f => [stem(f), f]))
    const series = $('#series').value.trim() || files[0].webkitRelativePath?.split('/')[0] || ''
    $('#series').value = ''
    route = 'library'
    scope = filter = ''
    render()
    const failures = [], added = []
    for (const [n,f] of files.entries()) {
      try {
        const entry = await sendFile(f, series, (n + 1) + '/' + files.length + ' ' + f.name)
        library.items.push(entry)
        added.push(entry.id)
        if (added.length === 1) selected.clear()
        selected.add(entry.id)
        rememberSelection()
        if (entry.kind === 'video' && subs.has(stem(f))) await captions(entry.id, subs.get(stem(f)))
      } catch (e) { failures.push(f.name + '：' + e.message) }
      if ($('#list')) $('#list').innerHTML = rows()
    }
    if (hub) await hub.refreshLearnerData()
    render()
    const msg = '已导入并选中 ' + added.length + ' 份资料。'
    if (failures.length) throw Error(msg + failures.join('；'))
    return msg
  })
}
function openReader(id, anchor = {}, mode = 'chat', quiz, attempt) {
  const entry = item(id)
  if (!entry && !quiz) return status('资料已删除。',true)
  $('#media')?.pause()
  tab = mode
  const md = entry?.kind === 'markdown'
  current = {id, page:entry?.kind === 'pdf' ? anchor.page || 1 : undefined,
    section: md ? anchor.section || entry.outline?.[0]?.section || 'L1' : undefined,
    time:entry?.kind === 'video' ? anchor.time ?? anchor.start ?? 0 : undefined, step:anchor.title ? anchor : null,
    enhanced:entry?.enhanced, kind: entry?.kind}
  results = []
  activeQuiz = quiz ? {quiz,attempt} : undefined
  const pdf = current.page
  $('#viewer').innerHTML = '<div class="flex spread heading"><div class="desc"><strong>' +
    esc(entry?.name || '资料已删除') + '</strong><p id="location"></p></div><div class="flex">' +
    (entry ? btn('mark-skip','跳过此段','quiet','记录为自行跳过（不会误判为已掌握）') : '') +
    btn('companion',ic('layout'),'quiet',companionTitle()) + btn('settings',ic('settings'),'bookmark','模型设置') + btn('close',ic('close'),'bookmark','关闭') +
    '</div></div><div id="notice" role="status"></div><div class="reader">' +
    btn('awaken',ic('star',16),'quiet','唤起 AI 伴学') + '<section>' +
    (entry ? (pdf ? '<div class="pageTools">' + btn('prev','上一页','outline') +
      '<input id="number" aria-label="页码" type="number" min="1" max="' + entry.pages + '"> / ' + entry.pages +
      btn('next','下一页','outline') + btn('zoom','放大','quiet') + btn('living-lab','✦ 活教材实验','outline','打开根轨迹教学实验') + '<a id="original" target="_blank" rel="noopener">原 PDF ↗</a></div>' +
      '<div id="sheet"><div class="paper"><img id="scan" alt="PDF 当前页"><div id="match" hidden></div><div id="annotations" aria-hidden="true"></div></div></div>' :
      md ? '<div class="pageTools"><select id="md-section" aria-label="选择章节"></select><a id="original" target="_blank" rel="noopener">原文件 ↗</a></div><div id="md-sheet" class="md-sheet"><p class="blank">正在加载笔记…</p></div>' :
      '<video controls playsinline preload="metadata" id="media"></video><div id="clip"></div>') :
      '<p>原资料已删除，答题记录仍可查看。</p>') +
    (current.step ? '<div class="hint"><strong>' + esc(anchor.title) + '</strong><p>' + esc(anchor.reason || anchor.text || '') + '</p></div>' : '') +
    '</section><div id="cw-handle" title="拖动调节宽度"></div><section class="companion"><div id="tabs" class="tabs"></div><div id="content"></div></section></div>' +
    '<div id="selbubble" hidden></div>'
  applyCompanion()
  if (!$('#viewer').open) $('#viewer').showModal()
  if (prefs.companionW) $('#viewer').style.setProperty('--companion-w', prefs.companionW)
  $('#cw-handle').onpointerdown = e => {
    e.preventDefault()
    const viewer = $('#viewer')
    const move = ev => {
      const rect = viewer.getBoundingClientRect()
      const w = Math.min(Math.max(rect.right - ev.clientX, 300), rect.width * 0.7)
      viewer.style.setProperty('--companion-w', Math.round(w) + 'px')
    }
    const up = () => {
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
      prefs.companionW = viewer.style.getPropertyValue('--companion-w')
      save()
    }
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
  }
  if (pdf && !$('#sheet').dataset.selectionBound) {
    $('#sheet').dataset.selectionBound = '1'
    bindPageSelection($('#sheet'), () => current.page)
    $('#sheet').addEventListener('pageselection', e => showBubble(e.detail))
  }
  if (pdf) {
    $('#scan').onerror = () => status('页面加载失败，请尝试打开原 PDF。',true)
    $('#number').onchange = e => flip(Number(e.target.value))
    flip(pdf)
  } else if (md && entry) {
    $('#original').href = source(id) + '/file'
    loadMarkdownReader(id, current.section)
  } else if (entry) {
    const player = $('#media')
    player.onerror = () => status('视频无法播放，请检查浏览器是否支持此编码。',true)
    player.onloadedmetadata = () => {
      player.currentTime = current.time
      let stop = anchor.end
      player.ontimeupdate = () => {
        if (player !== $('#media')) return
        current.time = player.currentTime
        if (stop && current.time >= stop) { player.pause(); stop = undefined }
        locate()
      }
    }
    player.src = source(id) + '/file'
    if (anchor.end) $('#clip').innerHTML = '推荐片段 · ' + where(anchor) + '　到结尾自动暂停，点击播放可继续。'
    locate()
  }
  tutor()
}
let handoffTimer
function locate() {
  const {id,page,time,section} = current
  $('#location').textContent = where(current)
  prefs.positions[id] = {page,time,section}
  prefs.last = id
  save()
  clearTimeout(handoffTimer)
  handoffTimer = setTimeout(() => {
    if (!item(id)) return
    fetch('/api/sync/handoff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        learnerId: getActiveLearnerId(),
        materialId: id,
        locator: { ...(page ? { page } : {}), ...(section ? { section } : {}), ...(Number.isFinite(time) ? { time } : {}) },
        deviceId: 'desktop',
        deviceName: '桌面端'
      })
    }).catch(() => {})
  }, 600)
}
async function loadMarkdownReader(id, targetSection) {
  try {
    const data = await request(source(id) + '/content')
    if (current?.id !== id) return
    const select = $('#md-section'), sheet = $('#md-sheet')
    if (!select || !sheet) return
    const secs = data.sections || []
    select.innerHTML = secs.map(s => `<option value="${esc(s.section)}">${esc(s.headingPath)} (${esc(s.section)})</option>`).join('')
    const show = secId => {
      const found = secs.find(s => s.section === secId) || secs[0]
      if (!found) return
      current.section = found.section
      select.value = found.section
      sheet.innerHTML = `<div class="md-sec-head"><strong>${esc(found.headingPath)}</strong><small>${esc(found.section)}</small></div>` + renderAnswerMarkdown(found.text)
      mountDynamic(sheet)
      locate()
    }
    select.onchange = e => show(e.target.value)
    show(targetSection)
  } catch (e) {
    if ($('#md-sheet')) $('#md-sheet').innerHTML = `<p class="error">${esc(e.message)}</p>`
  }
}

// 划选驱动交互（issue #5 MVP）：pageselection 事件 → 选区气泡菜单。
// 解释/考考我走既有 ask/quiz 管道（自动带页码+选区原文）；提问把选区放进输入框。批注层留待下一批。
function showBubble({ page, text }) {
  hideBubble()
  const bubble = $('#selbubble')
  const short = text.length > 60 ? text.slice(0, 60) + '…' : text
  bubble.innerHTML = '<strong>' + esc(short) + '</strong><div class="flex">' +
    btn('sel-explain','✨ 解释','primary') + btn('sel-quiz','🎯 考考我','outline') + btn('sel-ask','💬 提问','outline') + '</div>'
  bubble.hidden = false
  const range = getSelection?.()?.rangeCount ? getSelection().getRangeAt(0).getBoundingClientRect() : null
  const rect = bubble.getBoundingClientRect()
  let x = range ? range.left + range.width / 2 - rect.width / 2 : 40
  let y = range ? range.top - rect.height - 10 : 40
  x = Math.max(8, Math.min(x, innerWidth - rect.width - 8))
  y = Math.max(8, y)
  if (range && range.top < rect.height + 20) y = range.bottom + 10
  bubble.style.left = x + 'px'
  bubble.style.top = y + 'px'
  bubble.onclick = e => {
    const action = e.target.closest('[data-a]')?.dataset.a
    if (!action) return
    hideBubble()
    const quoted = '（第' + page + '页选区）「' + text + '」'
    const wake = () => { if ($('#viewer').dataset.companion === 'hide') setCompanion('float') }
    if (action === 'sel-explain') { wake(); ask(false, '请解释这段内容，用我当前的进度能听懂的话：' + quoted) }
    else if (action === 'sel-quiz') { wake(); ask(true, '考考我这段内容：' + quoted) }
    else if (action === 'sel-ask') {
      wake()
      tab = 'chat'
      tutor()
      $('#query').value = current.draft = '关于 ' + quoted + '，我想问：'
      $('#query').focus()
    }
  }
}
function hideBubble() {
  const bubble = $('#selbubble')
  if (bubble) bubble.hidden = true
}

// Living Textbook (A2): focused experiment overlay anchored to the reader, never a chat message.
// Keeps the underlying reader DOM intact so page, zoom and scroll survive close/Esc.
let labSession = null
function ensureLabDialog() {
  let dialog = $('#living-lab')
  if (dialog) return dialog
  dialog = document.createElement('dialog')
  dialog.id = 'living-lab'
  dialog.className = 'll-dialog'
  dialog.setAttribute('aria-labelledby', 'll-title')
  dialog.innerHTML = '<div class="ll-shell">' +
    '<header class="ll-top"><div><div class="ll-eyebrow">LIVING TEXTBOOK · 活教材</div><h2 id="ll-title">让根轨迹图动起来</h2></div>' +
    '<div class="ll-top-actions"><span class="ll-disclaimer">示例参数，非原图重建</span><button type="button" class="ll-close" data-a="lab-close" aria-label="关闭实验">×</button></div></header>' +
    '<div class="ll-body"><div class="ll-context"><div class="ll-context-label">对照原位置 · <span class="ll-page-label"></span></div>' +
    '<div class="ll-source-frame"><img class="ll-source-img" alt="教材原图对照"></div>' +
    '<div class="ll-equation"><small>本实验的独立教学模型</small><div class="ll-g">G(s) = K / [s(s + 2)]</div><div class="ll-char">单位负反馈 → s² + 2s + K = 0</div></div>' +
    '<p class="ll-note">这是确定性的教学示例，不声称复刻或还原教材原图参数。教材原图保留在左侧供你对照。</p></div>' +
    '<section class="ll-stage"><div class="ll-predict"><div class="ll-step-tag">第 1 步 · 先预测</div><h3>K 从 0.5 增到 2，两个实根会怎样？</h3>' +
    '<p class="ll-prompt-sub">先写下直觉，再用拖动验证。预测不会被写入掌握度。</p><div class="ll-options">' +
    '<button type="button" class="ll-option" data-a="lab-predict:real"><b>仍是两个实根</b><span>两个根一直留在实轴上</span></button>' +
    '<button type="button" class="ll-option" data-a="lab-predict:complex"><b>变为共轭复根</b><span>先靠近，再离开实轴成对出现</span></button>' +
    '<button type="button" class="ll-option" data-a="lab-predict:unsure"><b>不确定</b><span>保留判断，直接观察现象</span></button></div>' +
    '<button type="button" class="ll-skip" data-a="lab-skip">跳过预测，直接实验 →</button></div>' +
    '<div class="ll-lab-view" hidden><div class="ll-step-tag">第 2 步 · 再拖动验证</div><div class="ll-feedback" role="status"></div>' +
    '<div class="ll-mission"><div><b>观察任务：把 K 拖过 1</b><span class="ll-mission-state">当前未跨过临界点</span></div><div class="ll-mission-actions"><button type="button" data-a="lab-k" data-k="0.5">回到 0.5</button><button type="button" class="primary" data-a="lab-k" data-k="2">停在 K=2 验证</button></div></div>' +
    '<div class="ll-root-host"></div><div class="ll-takeaway"><b>判断钥匙 · 判别式 Δ = 4 − 4K</b><span>K &lt; 1：两个实根</span><span>K = 1：在 s = −1 汇合成重根</span><span>K &gt; 1：分为 −1 ± i√(K−1)</span></div></div></section></div></div>'
  document.body.append(dialog)
  dialog.addEventListener('close', () => closeLivingLab())
  return dialog
}
function openLivingLab(sourceButton) {
  closeLivingLab()
  if (!$('#viewer')?.open || !current?.page) return
  const dialog = ensureLabDialog()
  const card = sourceButton?.closest?.('.object-card')
  const figure = card?.querySelector('img')?.src || $('#scan')?.src || ''
  const sheet = $('#sheet')
  labSession = { cleanup: null, invoker: sourceButton, scroll: sheet?.scrollTop ?? 0,
    zoom: sheet?.classList.contains('zoom'), maxK: 0.5 }
  dialog.dataset.outcome = ''
  dialog.querySelector('.ll-page-label').textContent = '第 ' + current.page + ' 页' + (card ? ' · 选中插图' : ' · 阅读器工具区')
  const img = dialog.querySelector('.ll-source-img')
  img.src = figure
  img.hidden = !figure
  dialog.querySelector('.ll-predict').hidden = false
  dialog.querySelector('.ll-lab-view').hidden = true
  dialog.querySelector('.ll-root-host').replaceChildren()
  if (!dialog.open) dialog.showModal()
  dialog.querySelector('.ll-option')?.focus()
}
function startLabExperiment(choice) {
  if (!labSession || !$('#living-lab')?.open) return
  const dialog = $('#living-lab')
  const labels = { real: '仍是两个实根', complex: '变为共轭复根', unsure: '不确定', skip: '已跳过预测' }
  const feedback = {
    complex: ['good', '预测正确：K = 0.5 时 Δ > 0，仍是两个实根；K = 2 时 Δ < 0，根离开实轴变成 −1 ± i。现在亲手拖过 K = 1 看它们如何汇合。'],
    real: ['wrong', '你的预测是“仍是两个实根”。先别急着看结论：从 K = 0.5 慢慢拖过 1，观察两个绿点靠近、重合，再继续分离。'],
    unsure: ['neutral', '你选择了“不确定”。没关系，把 K 从 0.5 拖到 2：重点观察 K = 1 前后根的位置变化。'],
    skip: ['neutral', '已跳过预测。直接把 K 从 0.5 拖过 1，再到 K = 2 检查根的实部和虚部。']
  }[choice] || ['neutral', labels.skip]
  dialog.dataset.outcome = choice
  dialog.querySelector('.ll-predict').hidden = true
  dialog.querySelector('.ll-lab-view').hidden = false
  const box = dialog.querySelector('.ll-feedback')
  box.className = 'll-feedback ' + feedback[0]
  box.textContent = '你的预测：' + labels[choice] + '。' + feedback[1]
  const host = dialog.querySelector('.ll-root-host')
  if (!labSession.cleanup) {
    labSession.cleanup = mountRootLocus(host, { initialK: 0.5, onKChange(k) {
      if (!labSession) return
      labSession.maxK = Math.max(labSession.maxK, k)
      const state = dialog.querySelector('.ll-mission-state')
      state.textContent = labSession.maxK >= 1 ? '✓ 已越过 K=1（当前 K=' + k.toFixed(2) + '）' : '当前 K=' + k.toFixed(2) + '，继续向右拖'
      state.classList.toggle('done', labSession.maxK >= 1)
    } })
  }
  dialog.querySelector('[data-a="lab-k"][data-k="2"]')?.focus()
}
function setLabK(value) {
  const slider = $('#living-lab .rlab-slider')
  if (!slider) return
  slider.value = String(value)
  slider.dispatchEvent(new Event('input', { bubbles: true }))
}
function closeLivingLab() {
  const session = labSession
  if (!session) return
  labSession = null
  session.cleanup?.()
  const dialog = $('#living-lab')
  if (dialog) {
    if (dialog.open) dialog.close()
    dialog.querySelector('.ll-root-host')?.replaceChildren()
  }
  const sheet = $('#sheet')
  if (sheet && $('#viewer')?.open) {
    sheet.classList.toggle('zoom', session.zoom)
    sheet.scrollTop = session.scroll
  }
  const target = session.invoker?.isConnected ? session.invoker : $('[data-a="living-lab"]')
  target?.focus?.({ preventScroll: true })
}
document.addEventListener('click', e => {
  if (!$('#selbubble')?.hidden && !e.target.closest('#selbubble')) {
    // 拖拽划选结束也会派发 click（选区未折叠），这是显示气泡的来源，不能关
    if (!getSelection()?.isCollapsed) return
    hideBubble()
  }
}, true)
document.addEventListener('keydown', e => {
  const bubble = $('#selbubble')
  if (e.key === 'Escape' && bubble && !bubble.hidden) { e.preventDefault(); e.stopPropagation(); hideBubble(); return }
  if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? '')) return
  if (!$('#viewer')?.open || (bubble && bubble.hidden)) return
  const text = String(getSelection?.() ?? '').trim()
  if (!text) return
  if (e.key === 'e' || e.key === 'E') { hideBubble(); if ($('#viewer').dataset.companion === 'hide') setCompanion('float'); ask(false, '请解释这段内容，用我当前的进度能听懂的话：（第' + current.page + '页选区）「' + text.slice(0, 300) + '」') }
  else if (e.key === 'q' || e.key === 'Q') { hideBubble(); if ($('#viewer').dataset.companion === 'hide') setCompanion('float'); ask(true, '考考我这段内容：（第' + current.page + '页选区）「' + text.slice(0, 300) + '」') }
})

// AI 伴学栏三态：hide 沉浸 / float 浮层 / dock 分栏。偏好记忆在 prefs（localStorage）。
const companionStates = ['hide','float','dock']
function applyCompanion() {
  const state = companionStates.includes(prefs.companion) ? prefs.companion : 'hide'
  $('#viewer').dataset.companion = state
  const button = $('[data-a=companion]')
  if (button) { button.title = companionTitle(); button.setAttribute('aria-label', companionTitle()) }
}
function companionTitle() {
  return { hide:'伴学：隐藏（点击切为浮层）', float:'伴学：浮层（点击切为分栏）', dock:'伴学：分栏（点击隐藏）' }[prefs.companion || 'hide'] || ''
}
function setCompanion(state) {
  prefs.companion = state
  save()
  applyCompanion()
}
function flip(page, bbox) {
  closeLivingLab()
  const max = item(current.id).pages
  if (!Number.isInteger(page) || page < 1 || page > max) page = current.page
  current.page = page
  $('#number').value = page
  const box = $('#match')
  box.hidden = true
  const token = ++scanRequest
  $('#scan').onload = () => {
    const fresh = () => token === scanRequest
    overlayPageText($('#scan').parentElement, current, page, fresh)
      .catch(error => console.warn(`第 ${page} 页文字层：` + error.message))
    if (current.enhanced) overlayPageObjects($('#scan').parentElement, current, page, fresh)
      .catch(error => console.warn(`第 ${page} 页增强层：` + error.message))
    if (!bbox) return
    const [x,y,right,bottom] = bbox
    box.style.inset = [y,1-right,1-bottom,x].map(v => 100*v + '%').join(' ')
    box.hidden = false
    $('#sheet').scrollTop = Math.max(0,box.offsetTop - 90)
  }
  $('#scan').src = source(current.id) + '/page?n=' + page
  $('#sheet').scrollTop = 0
  $('#original').href = source(current.id) + '/file#page=' + page
  $('[data-a=prev]').disabled = page === 1
  $('[data-a=next]').disabled = page === max
  locate()
}
function tutor() {
  const tabs = {chat:'问答',quiz:'测验',find:'目录 / 搜索',path:'路径'}
  $('#tabs').innerHTML = Object.entries(tabs).map(([key,title]) => btn('tab:' + key,title,key === tab ? 'on' : '')).join('')
  const panel = $('#content')
  const available = item(current.id)
  if (tab === 'quiz') {
    panel.innerHTML = (available ? '<div class="flex wrap">' + btn('quiz',ic('star',16) + '根据当前位置出题','primary') +
      btn('diagnose','从当前位置创建知识点','outline') + '</div>' : '') +
      (activeQuiz ? quizPanel() : '<p class="blank">随时从当前页或画面出题。交卷后可在测验记录里查看答题过程。</p>')
  } else if (tab === 'path') panel.innerHTML = pathPanel()
  else if (!available) panel.textContent = '原资料已删除。'
  else if (tab === 'find') {
    panel.innerHTML = '<form id="find"><input type="search" aria-label="检索" placeholder="检索本资料中的知识点"><button class="primary">查找</button></form><div id="hits"></div>'
    $('#find').onsubmit = e => { e.preventDefault(); search($('#find input').value.trim()) }
    search('')
  } else {
    panel.innerHTML = '<div id="conversation"></div><form id="askForm">' +
      '<textarea id="query" placeholder="针对当前位置提问…" required maxlength="1500"></textarea><div class="flex spread">' +
      btn('quiz',ic('star',16) + '出题','outline') + '<button class="primary">提问 ' + ic('arrow') + '</button></div></form>'
    $('#query').value = current.draft || ''
    $('#query').oninput = e => { current.draft = e.target.value }
    $('#askForm').onsubmit = e => { e.preventDefault(); ask(false) }
    $('#query').onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing && !e.shiftKey) { e.preventDefault(); $('#askForm').requestSubmit() }
    }
    conversation()
  }
}
function conversation() {
  const thread = $('#conversation')
  const entries = historyData.questions.filter(q => q.id === current.id)
  thread.innerHTML = entries.length ? entries.slice().reverse().map(q =>
    '<div class="question">' + esc(q.question) + '</div><div class="answer">' +
    link('goto:' + q.uuid,where(q)) + renderAnswerMarkdown(q.answer) + renderBlocks(q) + references(q) + '</div>').join('') :
    '<div class="blank">' + ic('star',28) + '<h3>AI 伴学</h3><p>翻到想问的页面或暂停在某一帧，直接提问。也可以生成随堂测验。</p></div>'
  mountDynamic(thread)
  thread.scrollTop = thread.scrollHeight
}
function references(q) {
  return q.sources?.length ? '<details><summary>查看依据 · ' + q.sources.length + '</summary>' +
    q.sources.map((s,i) => btn('ref:' + q.uuid + ':' + i,esc(s.name) + ' · ' + where(s) + '<br>' + esc(s.text || s.title || ''),'source')).join('') + '</details>' : ''
}
// 生成式 UI：白名单组件渲染。数学由服务端 KaTeX 渲染成受信 HTML；
// 任何一块渲染失败只降级该块（console.warn），不影响其余内容。
let katexLoading
function loadKatex() {
  if (window.katex) return Promise.resolve(window.katex)
  if (!katexLoading) {
    katexLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = '/vendor/katex/katex.min.js'
      script.onload = () => resolve(window.katex)
      script.onerror = () => { katexLoading = undefined; reject(Error('katex 加载失败')) }
      document.head.append(script)
    })
  }
  return katexLoading
}
// 回答正文渲染：markdown → DOMPurify 消毒；$$…$$/$…$ 先占位后 KaTeX 异步增强；
// ```mermaid 围栏转图（模型训练惯性，不依赖 blocks 协议）。
function renderAnswerMarkdown(text) {
  const math = []
  const staged = text.replace(/\$\$([^\n]+?)\$\$|\$([^\n$]+?)\$/g, (whole, display, inline) => {
    math.push({ whole, display: Boolean(display), latex: display ?? inline })
    return '\n@@MATH' + (math.length - 1) + '@@\n'
  })
  let html
  try {
    html = DOMPurify.sanitize(marked.parse(staged))
  } catch (e) {
    console.warn('markdown 渲染失败，降级纯文本：', e.message)
    return '<p class="prose">' + esc(text) + '</p>'
  }
  html = html.replace(/@@MATH(\d+)@@/g, (m, idx) => {
    const item = math[Number(idx)]
    if (!item) return m
    return '<code class="math-pending' + (item.display ? ' math-block' : '') + '">' + esc(item.latex) + '</code>'
  })
  return '<div class="md-answer">' + html + '</div>'
}
async function enhanceMath(root) {
  const pending = [...root.querySelectorAll('.math-pending')]
  if (!pending.length) return
  try {
    const katex = await loadKatex()
    for (const node of pending) {
      const display = node.classList.contains('math-block')
      node.outerHTML = katex.renderToString(node.textContent, { displayMode: display, throwOnError: false })
    }
  } catch (e) { console.warn('公式渲染失败，保留 LaTeX 源码：', e.message) }
}
async function enhanceMermaidFences(root) {
  const fences = [...root.querySelectorAll('code.language-mermaid')]
  for (const node of fences) {
    const pre = node.closest('pre')
    const host = document.createElement('div')
    host.className = 'mermaid-host block-card diagram'
    host.setAttribute('data-mermaid', node.textContent)
    pre.replaceWith(host)
  }
  if (fences.length) mountDynamic(root)
}

let mermaidLoading
function loadMermaid() {
  if (window.mermaid) return Promise.resolve(window.mermaid)
  if (!mermaidLoading) {
    mermaidLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = '/vendor/mermaid/mermaid.min.js'
      script.onload = () => { window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', themeVariables: { fontSize: '13px' } }); resolve(window.mermaid) }
      script.onerror = () => { mermaidLoading = undefined; reject(Error('mermaid 加载失败')) }
      document.head.append(script)
    })
  }
  return mermaidLoading
}
function chartSvg(block) {
  const W = 420, H = 240, pad = 34, colors = ['#14958a', '#4c6ef5', '#e8590c', '#9c36b5']
  const all = block.series.flatMap(s => s.data)
  const max = Math.max(...all, 0), min = Math.min(...all, 0)
  const span = (max - min) || 1
  const x = i => pad + i * (W - pad * 2) / Math.max(block.xLabels.length - 1, 1)
  const y = v => H - pad - (v - min) * (H - pad * 2) / span
  let out = ''
  for (const v of [max, (max + min) / 2, min])
    out += '<line x1="' + pad + '" y1="' + y(v) + '" x2="' + (W - pad) + '" y2="' + y(v) + '" stroke="#e4e6f2"/>' +
      '<text x="' + (pad - 6) + '" y="' + (y(v) + 4) + '" font-size="10" text-anchor="end" fill="#505a77">' + (+v.toFixed(2)) + '</text>'
  block.xLabels.forEach((label, i) => {
    out += '<text x="' + x(i) + '" y="' + (H - pad + 14) + '" font-size="10" text-anchor="middle" fill="#505a77">' + esc(label) + '</text>'
  })
  if (block.type === 'bar') {
    const width = (W - pad * 2) / block.xLabels.length
    block.series.forEach((s, si) => s.data.forEach((v, i) => {
      out += '<rect x="' + (pad + i * width + width * si / block.series.length + 1) + '" y="' + y(Math.max(v, 0)) +
        '" width="' + Math.max(width / block.series.length - 2, 2) + '" height="' + Math.abs(y(v) - y(0)) +
        '" fill="' + colors[si % colors.length] + '"/>'
    }))
  } else {
    block.series.forEach((s, si) => {
      const points = s.data.map((v, i) => x(i) + ',' + y(v)).join(' ')
      if (block.type === 'line') out += '<polyline points="' + points + '" fill="none" stroke="' + colors[si % colors.length] + '" stroke-width="2"/>'
      else s.data.forEach((v, i) => { out += '<circle cx="' + x(i) + '" cy="' + y(v) + '" r="3" fill="' + colors[si % colors.length] + '"/>' })
    })
  }
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img">' + out + '</svg>' +
    block.series.map((s, si) => '<span class="legend"><i style="background:' + colors[si % colors.length] + '"></i>' + esc(s.name) + '</span>').join('')
}
async function renderDiagram(node) {
  const mermaid = await loadMermaid()
  let source = node.dataset.mermaid
  try {
    const { svg } = await mermaid.render('mmd-' + Math.random().toString(36).slice(2), source)
    node.innerHTML = svg
    node.removeAttribute('data-mermaid')
    return
  } catch (e) {
    // 防御重试：模型常把 [a2]、(补充) 这类形状字符写进节点文本，全角化后重试一次
    source = source.replace(/[\[\](){}]/g, ch => ({ '[': '［', ']': '］', '(': '（', ')': '）', '{': '｛', '}': '｝' }[ch]))
    const { svg } = await mermaid.render('mmd-' + Math.random().toString(36).slice(2), source)
    node.innerHTML = svg
    node.removeAttribute('data-mermaid')
  }
}
function renderBlocks(q) {
  if (!Array.isArray(q.blocks) || !q.blocks.length) return ''
  return '<div class="blocks">' + q.blocks.map(block => {
    try {
      if (block.kind === 'concept') return '<div class="block-card concept"><strong>' + esc(block.term) + '</strong>' +
        '<p class="prose">' + (block.definitionHtml || esc(block.definition)) + '</p>' + concepts(block.refs) + '</div>'
      if (block.kind === 'table') return '<div class="block-card"><div class="table-scroll"><table class="block-table">' +
        (block.title ? '<caption>' + esc(block.title) + '</caption>' : '') +
        '<thead><tr>' + block.columns.map(c => '<th>' + esc(c) + '</th>').join('') + '</tr></thead><tbody>' +
        block.rows.map(r => '<tr>' + r.map(c => '<td>' + esc(c) + '</td>').join('') + '</tr>').join('') +
        '</tbody></table></div></div>'
      if (block.kind === 'derivation') return '<div class="block-card derivation">' +
        (block.title ? '<strong>' + esc(block.title) + '</strong>' : '') +
        '<ol class="block-steps">' + block.steps.map(s => '<li>' +
          (s.label ? '<span class="step-label">' + esc(s.label) + '</span>' : '') +
          (s.html ? '<span class="katex-host">' + s.html + '</span>'
                  : '<code class="latex">' + esc(s.latex) + '</code>') + '</li>').join('') + '</ol></div>'
      if (block.kind === 'diagram') return '<div class="block-card diagram">' +
        '<div class="block-head">' + (block.title ? '<strong>' + esc(block.title) + '</strong>' : '') + btn('expand','⛶','outline') + '</div>' +
        '<div class="mermaid-host" data-mermaid="' + esc(block.mermaid) + '" data-expand="' + esc(block.title || '思维导图') + '"><code class="latex">' + esc(block.mermaid) + '</code></div></div>'
      if (block.kind === 'chart') return '<div class="block-card chart">' +
        '<div class="block-head">' + (block.title ? '<strong>' + esc(block.title) + '</strong>' : '') + btn('expand','⛶','outline') + '</div>' +
        '<div class="chart-host" data-expand="' + esc(block.title || '图表') + '">' + chartSvg(block) + '</div></div>'
      if (block.kind === 'evidence') {
        if (block.etype === 'formula') return '<div class="block-card evidence">' +
          (block.title ? '<strong>' + esc(block.title) + '</strong>' : '') +
          (block.html ? '<span class="katex-host">' + block.html + '</span>' : '<code class="latex">' + esc(block.latex) + '</code>') +
          concepts(block.refs) + '</div>'
        if (block.etype === 'image') return '<div class="block-card evidence">' +
          '<div class="block-head">' + (block.title ? '<strong>' + esc(block.title) + '</strong>' : '') + btn('expand','⛶','outline') + '</div>' +
          '<img class="evidence-img" data-expand="' + esc(block.title || '资料插图') + '" src="/api/media/' + encodeURIComponent(q.id) + '/mineru/' + encodeURIComponent(block.image) + '" alt="资料插图">' +
          concepts(block.refs) + '</div>'
        return ''
      }
      if (block.kind === 'quiz' && block.quizId) return '<div class="block-card quiz">' +
        btn('embed:' + block.quizId,'🧠 考考我 · ' + (block.count || 3) + ' 题','primary') + '</div>'
      if (block.kind === 'html') {
        return '<div class="block-card html-block">' +
          '<div class="block-head">' + (block.title ? '<strong>' + esc(block.title) + '</strong>' : '') + btn('expand','⛶','outline') + '</div>' +
          '<iframe class="block-frame" data-expand="' + esc(block.title || '交互图形') + '" sandbox="allow-scripts" ' +
          'style="height:' + (Number.isFinite(block.height) ? block.height : 480) + 'px" referrerpolicy="no-referrer" src="/sandbox#' + encodeURIComponent(block.code) + '"></iframe></div>'
      }
      return ''
    } catch (e) { console.warn('组件块渲染失败，已降级：', e.message); return '' }
  }).join('') + '</div>'
}
function mountDynamic(root) {
  root.querySelectorAll('[data-mermaid]').forEach(node => renderDiagram(node).catch(e => console.warn('mermaid 渲染失败：', e.message)))
  enhanceMath(root)
  enhanceMermaidFences(root)
}
// lightbox：块内容全屏查看，滚轮缩放 + 拖拽平移 + 重置 + Esc 关闭
let lightboxState
function ensureLightbox() {
  if ($('#lightbox')) return
  const overlay = document.createElement('dialog')
  overlay.id = 'lightbox'
  overlay.innerHTML = '<div class="lightbox-bar"><span id="lightbox-title"></span>' +
    btn('lightbox-reset', '重置', 'outline') + btn('lightbox-close', '关闭 ✕', 'outline') + '</div>' +
    '<div class="lightbox-stage"><div class="lightbox-content"></div></div>'
  document.body.append(overlay)
  const stage = overlay.querySelector('.lightbox-stage'), content = overlay.querySelector('.lightbox-content')
  lightboxState = { scale: 1, tx: 0, ty: 0, content, stage }
  const apply = () => { content.style.transform = 'translate(' + lightboxState.tx + 'px,' + lightboxState.ty + 'px) scale(' + lightboxState.scale + ')' }
  const reset = () => { lightboxState.scale = 1; lightboxState.tx = 0; lightboxState.ty = 0; apply() }
  overlay.querySelector('[data-a="lightbox-reset"]').onclick = reset
  overlay.querySelector('[data-a="lightbox-close"]').onclick = () => overlay.close()
  overlay.addEventListener('wheel', e => {
    e.preventDefault()
    lightboxState.scale = Math.min(Math.max(lightboxState.scale * (e.deltaY < 0 ? 1.12 : 0.9), 0.2), 12)
    apply()
  }, { passive: false })
  let drag = null
  stage.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, tx: lightboxState.tx, ty: lightboxState.ty }; stage.setPointerCapture(e.pointerId) })
  stage.addEventListener('pointermove', e => {
    if (!drag) return
    lightboxState.tx = drag.tx + e.clientX - drag.x
    lightboxState.ty = drag.ty + e.clientY - drag.y
    apply()
  })
  stage.addEventListener('pointerup', () => { drag = null })
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && overlay.open) { e.preventDefault(); e.stopPropagation(); overlay.close() }
  })
}
function openLightbox(title, node) {
  ensureLightbox()
  const overlay = $('#lightbox')
  overlay.querySelector('#lightbox-title').textContent = title || ''
  const content = overlay.querySelector('.lightbox-content')
  const clone = node.cloneNode(true)
  clone.removeAttribute('style')
  clone.classList?.remove('evidence-img')
  content.replaceChildren(clone)
  if (!overlay.open) overlay.showModal()
  overlay.querySelector('[data-a="lightbox-reset"]').click()
  overlay.querySelector('[data-a="lightbox-close"]').focus()
}
function closeLightbox() {
  const overlay = $('#lightbox')
  if (overlay?.open) overlay.close()
  overlay?.querySelector('.lightbox-content')?.replaceChildren()
}
function expandButton(title, node) {
  const b = btn('lightbox', '⛶', 'outline')
  b.title = '全屏查看'
  b.addEventListener('click', e => { e.stopPropagation(); openLightbox(title, node) })
  return b
}
function concepts(refs) {
  return Array.isArray(refs) && refs.length
    ? '<p class="block-refs">' + refs.map(r => '<span class="cite">证据 ' + esc(r) + '</span>').join('') + '</p>' : ''
}
async function search(query) {
  const hits = $('#hits')
  try {
    const id = current.id
    hits.textContent = '检索中…'
    const entries = !query && current.page ? item(id).outline || [] :
      (await request(source(id) + '/search?' + new URLSearchParams({q:query,limit:100}))).results
    if (hits !== $('#hits') || $('#find input').value.trim() !== query) return
    results = entries
    hits.innerHTML = results.map((s,n) => btn('hit:' + n,
      '<span><small>' + where(s) + '</small><br>' + esc(s.title || (!s.page ? '视频片段' : '匹配正文')) +
      (s.text && (query || !s.page) ? '<span class="snippet">' + esc(s.text) + '</span>' : '') + '</span>','source')).join('') ||
      (query ? '没有匹配内容，请检查索引进度或换一个关键词。' : '暂无目录，输入关键词搜索。')
  } catch (e) { hits.textContent = e.message }
}
function ask(quiz) {
  run(quiz ? '正在生成测验…' : '正在查阅资料并回答…',async () => {
    const player = $('#media')
    player?.pause()
    if (player && (player.readyState < 1 || player.seeking)) throw Error('视频定位中，请稍后重试。')
    const snapshot = current
    const question = arguments.length > 1 ? arguments[1] : quiz ? undefined : $('#query').value.trim()
    const record = await post(quiz ? 'quiz' : 'ask',{...context(),id:current.id,page:current.page,section:current.section,time:player?.currentTime,question})
    if (record.embeddedQuiz) historyData.quizzes.unshift(record.embeddedQuiz)
    historyData[quiz ? 'quizzes' : 'questions'].unshift(record)
    if (snapshot !== current || !$('#viewer').open) { render(); return '已保存至' + (quiz ? '测验' : '问答') + '记录。' }
    if (quiz) {
      activeQuiz = {quiz:record}
      tab = 'quiz'
      tutor()
    } else if (tab === 'chat') {
      if ($('#query').value.trim() === question) current.draft = $('#query').value = ''
      conversation()
    } else return '回答已保存，在问答中查看。'
  })
}
function quizPanel() {
  const {quiz,attempt} = activeQuiz
  const title = '<h3 class="summary">随堂测验 · ' + where(quiz) + '</h3>'
  if (!quiz.questions) return title + '<p>' + esc(quiz.insufficient) + '</p>'
  return title + (attempt?.learningUpdate?.nextAction && hub ? hub.renderNextActionBanner(attempt.learningUpdate.nextAction) : '') +
    (attempt ? '<p>' + date(attempt) + ' · 答对 ' + attempt.score + '/' + attempt.total + '</p>' : '') +
    '<form id="quizForm">' + quiz.questions.map((q,i) => '<fieldset><legend>' + (i+1) + '. ' + esc(q.prompt) + '</legend>' +
      q.options.map((o,j) => {
        const picked = (attempt?.answers || activeQuiz.draft)?.[i] === j
        const cls = !attempt ? '' : j === q.answer ? 'good' : picked ? 'wrong' : ''
        return '<label class="' + cls + '"><input type="radio" name="q' + i + '" value="' + j + '" required ' +
          (attempt ? 'disabled' : '') + (picked ? ' checked' : '') + '>' + esc(o) + '</label>'
      }).join('') + (attempt ? '<p>正确答案：' + esc(q.options[q.answer]) + '</p><div class="prose">' + esc(q.explanation) + '</div>' : '') +
      '</fieldset>').join('') + (attempt ? '' : '<button class="primary">提交并保存记录</button>') + '</form>' + references(quiz)
}
document.addEventListener('submit', e => {
  if (e.target.id === 'kf-alias-form' || e.target.classList.contains('kf-override-form')) {
    e.preventDefault()
    run('正在保存…', async () => { await hub?.handleFormSubmit(e.target) })
    return
  }
  if (e.target.id !== 'quizForm') return
  e.preventDefault()
  run('保存答题记录…',async () => {
    const snapshot = activeQuiz
    const answers = [...new FormData(e.target).values()].map(Number)
    const attempt = await post('attempt',{quizId:snapshot.quiz.uuid,answers,learnerId:getActiveLearnerId()})
    historyData.attempts.unshift(attempt)
    snapshot.attempt = attempt
    if (hub) await hub.refreshLearnerData()
    if (snapshot === activeQuiz && tab === 'quiz') { tutor(); $('#content').scrollTop = 0 }
    render()
    return attempt.learningUpdate?.nextAction?.reason || '已保存答题记录并更新 FSRS 记忆状态。'
  })
})

function go(key) {
  if ($('#viewer').open) $('#viewer').close()
  route = key
  if (!busy) status()
  render()
  window.scrollTo(0,0)
}
document.addEventListener('change', e => {
  if (e.target.form?.id === 'quizForm') {
    activeQuiz.draft ??= []
    activeQuiz.draft[Number(e.target.name.slice(1))] = Number(e.target.value)
  }
  const id = e.target.dataset.select
  if (!id) return
  if (e.target.checked) selected.add(id)
  else selected.delete(id)
  rememberSelection()
})
document.addEventListener('click', e => {
  const kfBtn = e.target.closest('[data-kf]')
  if (kfBtn && hub) {
    if (!e.target.closest('aside')) document.body.classList.remove('expanded')
    run('正在处理…', async () => {
      await hub.handleAction(kfBtn.dataset.kf, kfBtn, {
        getGoal: () => prefs.goal || '',
        getSelectedIds: () => [...selected]
      })
    })
    return
  }
  const button = e.target.closest('[data-a]')
  if (!e.target.closest('aside')) document.body.classList.remove('expanded')
  if (!button) return
  const [action,id,n] = button.dataset.a.split(':')
  if (action !== 'menu') document.body.classList.remove('expanded')
  switch (action) {
    case 'menu': document.body.classList.add('expanded'); break
    case 'go': go(id); break
    case 'companion': setCompanion(companionStates[(companionStates.indexOf(prefs.companion || 'hide') + 1) % 3]); break
    case 'awaken': setCompanion((prefs.companion || 'hide') === 'hide' ? 'float' : 'hide'); break
    case 'settings': $('#settings').showModal(); break
    case 'close': button.closest('dialog').close(); break
    case 'import': if (!busy) $('#picker').showModal(); break
    case 'open': openReader(id,prefs.positions[id]); break
    case 'step': {
      const step = plan().steps[id]
      openReader(step.id,step)
      break
    }
    case 'done': {
      const key = plan().uuid + id
      prefs.completed[key] = !prefs.completed[key]
      save()
      if ($('#viewer').open) tutor()
      else render()
      break
    }
    case 'plan': {
      const p = historyData.plans.find(x => x.uuid === id)
      prefs.planId = planId = id
      prefs.goal = p.goal
      prefs.profile = p.profile
      selected = new Set(p.ids.filter(item))
      rememberSelection()
      go('path')
      break
    }
    case 'expand': {
      const card = button.closest('.block-card')
      const target = card?.querySelector('svg, iframe.block-frame, img.evidence-img')
      if (target) openLightbox(card.querySelector('.block-head strong')?.textContent || '查看', target)
      break
    }
    case 'record': case 'goto': case 'attempt': case 'ref': case 'embed': {
      const attempt = action === 'attempt' ? historyData.attempts.find(a => a.uuid === id) : null
      const quiz = historyData.quizzes.find(q => q.uuid === (attempt?.quizId || id))
      const q = quiz || historyData.questions.find(q => q.uuid === id)
      if (action === 'ref') {
        const ref = q.sources[n]
        openReader(ref.id,ref)
      } else openReader(q.id,q,quiz ? 'quiz' : 'chat',quiz,attempt)
      break
    }
    case 'hit': {
      const hit = results[id]
      if (hit.page) {
        flip(hit.page,hit.bbox)
        $('#hits .on')?.classList.remove('on')
        button.classList.add('on')
      } else if (hit.section) {
        loadMarkdownReader(current.id, hit.section)
        $('#hits .on')?.classList.remove('on')
        button.classList.add('on')
      } else openReader(current.id,hit)
      break
    }
    case 'mark-skip': {
      if (!current) break
      run('记录跳过状态…', async () => {
        await post('learner/events', {
          learnerId: getActiveLearnerId(),
          eventType: 'skip',
          materialId: current.id,
          page: current.page ?? null,
          section: current.section ?? null,
          time: Number.isFinite(current.time) ? current.time : null
        })
        if (hub) await hub.refreshLearnerData()
        return '已记为「自行跳过」（未作答验证，下次推荐将如实提示）。'
      })
      break
    }
    case 'tab': tab = id; tutor(); break
    case 'quiz': ask(true); break
    case 'diagnose': {
      const player = $('#media')
      if (player && (player.readyState < 1 || player.seeking)) return status('视频定位中，请稍后重试。',true)
      player?.pause()
      const params = new URLSearchParams({source:current.id})
      if ($('#textOnly').checked) params.set('textOnly','1')
      if (provider()?.protocol) params.set('configure',protocol.value)
      if (player) params.set('time',player.currentTime)
      else params.set('page',current.page)
      location.assign('/classic?' + params + '#custom-topic')
      break
    }
    case 'prev': flip(current.page - 1); break
    case 'next': flip(current.page + 1); break
    case 'zoom': button.textContent = $('#sheet').classList.toggle('zoom') ? '适宽' : '放大'; break
    case 'living-lab': openLivingLab(button); break
    case 'lab-close': closeLivingLab(); break
    case 'lab-skip': startLabExperiment('skip'); break
    case 'lab-predict': startLabExperiment(id); break
    case 'lab-k': setLabK(Number(button.dataset.k)); break
    case 'none': case 'all':
      selected = new Set(action === 'all' ? visible().map(i => i.id) : [])
      rememberSelection()
      $('#list').innerHTML = rows()
      break
    case 'subtitle': {
      const file = document.createElement('input')
      file.type = 'file'
      file.accept = '.srt,.vtt'
      file.onchange = () => run('正在保存字幕…',async () => {
        await captions(id,file.files[0])
        render()
        return '字幕已保存。'
      })
      file.click()
      break
    }
    case 'delete':
      if (confirm('删除《' + item(id).name + '》及其索引？已有问答和测验记录仍将保留。')) run('正在删除…',async () => {
        await request(source(id),{method:'DELETE'})
        refreshReviews()
        library.items = library.items.filter(i => i.id !== id)
        if (!library.items.some(i => i.series === scope)) scope = ''
        selected.delete(id)
        delete prefs.positions[id]
        rememberSelection()
        render()
      })
      break
    case 'generate':
      if (!selected.size) { go('library'); status('请先导入或勾选资料。',true); return }
      if (!prefs.goal?.trim()) { $('#goal').focus(); status('请填写学习目标。',true); return }
      run('正在检索学习资料，生成推荐路径…',async () => {
        const result = await post('plan',context())
        historyData.plans.unshift(result)
        prefs.planId = planId = result.uuid
        save()
        go('path')
      })
  }
})
$('#viewer').onclose = () => {
  closeLivingLab()
  $('#media')?.pause()
  $('#viewer').replaceChildren()
  current = activeQuiz = undefined
  render()
}
async function refreshProgress() {
  if (!document.hidden && library?.items.some(i => ['pending','indexing'].includes(i.indexStatus?.state))) {
    try {
      const fresh = await request('/api/library')
      for (const i of fresh.items) {
        if (!item(i.id)) continue
        Object.assign(item(i.id),i)
        const node = $('#progress-' + i.id)
        if (node) node.innerHTML = progress(i)
      }
    } catch { /* keep the last known state while the local service restarts */ }
  }
  setTimeout(refreshProgress,5000)
}
run('正在打开学习空间…',async () => {
  hub = createKnowledgeHub({
    request,
    post,
    openAnchor: (id, anchor) => openReader(id, anchor),
    status,
    onRefresh: () => render()
  })
  ;[library,historyData] = await Promise.all([request('/api/library'), request('/api/history'), hub.refreshLearnerData()])
  selected = new Set(prefs.selected?.filter(item) ?? library.items.map(i => i.id))
  configure()
  render()
  refreshProgress()
})
