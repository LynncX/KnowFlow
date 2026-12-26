import { watchReviews } from './skill-reminders.js'
import { overlayPageText, overlayPageObjects } from './page-text.js'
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
 more:'M5 12h.5m6.5 0h.5m6.5 0h.5'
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
  : x.end ? clock(x.start) + '–' + clock(x.end) : clock(x.time || x.start || 0)
const date = x => new Date(x.createdAt).toLocaleString('zh-CN')
const link = (a, text, icon = 'right') => btn(a, text + ic(icon, 16), 'cite')
const sections = { home:['home','学习首页'], library:['folder','资料库'], path:['path','学习路径'],
  quizzes:['review','测验记录'], questions:['star','问答记录'] }
const protocol = $('#connection')
const realReview = document.createElement('section')
const refreshReviews = watchReviews(realReview, '知识点练习')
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
  return { ids:[...selected], goal:prefs.goal || '', profile:prefs.profile || '', provider:provider(), textOnly:prefs.textOnly, useHistory:prefs.useHistory }
}
function shell() {
  $('aside').innerHTML = '<div class="brand">' + logo + 'KnowFlow</div><small>我的空间</small>' +
    Object.entries(sections).map(([key, [icon, title]]) => btn('go:' + key, ic(icon) + title, route === key ? 'on' : '')).join('') +
    '<div class="foot">' + btn('settings', ic('settings') + '<span id="connectionName"></span>') +
    '<a href="/demo">体验旧版演示 ↗</a></div>'
  $('header').innerHTML = '<div class="flex">' + btn('menu', ic('menu'), 'mobile','菜单') +
    '<h1>' + sections[route][1] + '</h1></div><div class="flex tools">' + btn('settings', ic('settings'), 'bookmark','模型设置') +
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
    btn('generate','生成路径' + ic('arrow',16),'primary') + '</div></section>'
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
  const pdf = i.kind === 'pdf'
  return '<div class="row material"><input type="checkbox" data-select="' + i.id + '" aria-label="选入路径 ' + esc(i.name) + '" ' +
    (selected.has(i.id) ? 'checked' : '') + '>' + btn('open:' + i.id, art(n, i.kind) +
    '<div class="desc"><strong>' + esc(i.name) + '</strong><p>' + esc(i.series || (pdf ? 'PDF' : '视频')) +
    ' · ' + (pdf ? i.pages + ' 页' : clock(i.duration) + (i.captions ? ' · 有字幕' : ' · 无字幕')) +
    '</p><span id="progress-' + i.id + '">' + progress(i) + '</span></div>', 'lesson') +
    (!pdf ? btn('subtitle:' + i.id,'字幕','quiet','导入或替换字幕') : '') + btn('delete:' + i.id,ic('close',16),'quiet','删除资料') + '</div>'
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
      (q.questions ? btn('record:' + q.uuid,attempts.length ? '再做一次' : '继续答题','primary') : '') : '<p class="prose">' + esc(q.answer) + '</p>') +
      '<div>' + actions + '</div></article>'
  }).join('') : '<p class="blank">在阅读或播放时点击「' + (quizzes ? '出题' : '提问') + '」，记录将保存在这里。</p>') + '</section>'
}
function render() {
  shell()
  const grid = (left, right) => '<div class="layout"><div class="rail">' + left + '</div><div class="rail">' + right + '</div></div>'
  $('#page').innerHTML = route === 'home' ? grid(banner() + pathPanel(), planner() + review()) :
    route === 'library' ? grid(materials(),planner()) : route === 'path' ? grid(pathPanel(),planner() + planList()) : records()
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
    const files = all.filter(f => /\.(pdf|mp4|webm|m4v|mov)$/i.test(f.name))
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
  current = {id, page:entry?.kind === 'pdf' ? anchor.page || 1 : undefined,
    time:entry?.kind === 'video' ? anchor.time ?? anchor.start ?? 0 : undefined, step:anchor.title ? anchor : null,
    enhanced:entry?.enhanced}
  results = []
  activeQuiz = quiz ? {quiz,attempt} : undefined
  const pdf = current.page
  $('#viewer').innerHTML = '<div class="flex spread heading"><div class="desc"><strong>' +
    esc(entry?.name || '资料已删除') + '</strong><p id="location"></p></div><div class="flex">' +
    btn('settings',ic('settings'),'bookmark','模型设置') + btn('close',ic('close'),'bookmark','关闭') +
    '</div></div><div id="notice" role="status"></div><div class="reader"><section>' +
    (entry ? (pdf ? '<div class="pageTools">' + btn('prev','上一页','outline') +
      '<input id="number" aria-label="页码" type="number" min="1" max="' + entry.pages + '"> / ' + entry.pages +
      btn('next','下一页','outline') + btn('zoom','放大','quiet') + '<a id="original" target="_blank" rel="noopener">原 PDF ↗</a></div>' +
      '<div id="sheet"><div class="paper"><img id="scan" alt="PDF 当前页"><div id="match" hidden></div></div></div>' :
      '<video controls playsinline preload="metadata" id="media"></video><div id="clip"></div>') :
      '<p>原资料已删除，答题记录仍可查看。</p>') +
    (current.step ? '<div class="hint"><strong>' + esc(anchor.title) + '</strong><p>' + esc(anchor.reason || anchor.text || '') + '</p></div>' : '') +
    '</section><section class="companion"><div id="tabs" class="tabs"></div><div id="content"></div></section></div>'
  if (!$('#viewer').open) $('#viewer').showModal()
  if (pdf) {
    $('#scan').onerror = () => status('页面加载失败，请尝试打开原 PDF。',true)
    $('#number').onchange = e => flip(Number(e.target.value))
    flip(pdf)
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
function locate() {
  const {id,page,time} = current
  $('#location').textContent = where(current)
  prefs.positions[id] = {page,time}
  prefs.last = id
  save()
}
function flip(page, bbox) {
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
    link('goto:' + q.uuid,where(q)) + '<div class="prose">' + esc(q.answer) + '</div>' + references(q) + '</div>').join('') :
    '<div class="blank">' + ic('star',28) + '<h3>AI 伴学</h3><p>翻到想问的页面或暂停在某一帧，直接提问。也可以生成随堂测验。</p></div>'
  thread.scrollTop = thread.scrollHeight
}
function references(q) {
  return q.sources?.length ? '<details><summary>查看依据 · ' + q.sources.length + '</summary>' +
    q.sources.map((s,i) => btn('ref:' + q.uuid + ':' + i,esc(s.name) + ' · ' + where(s) + '<br>' + esc(s.text || s.title || ''),'source')).join('') + '</details>' : ''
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
    const question = quiz ? undefined : $('#query').value.trim()
    const record = await post(quiz ? 'quiz' : 'ask',{...context(),id:current.id,page:current.page,time:player?.currentTime,question})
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
  return title + (attempt ? '<p>' + date(attempt) + ' · 答对 ' + attempt.score + '/' + attempt.total + '</p>' : '') +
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
  if (e.target.id !== 'quizForm') return
  e.preventDefault()
  run('保存答题记录…',async () => {
    const snapshot = activeQuiz
    const answers = [...new FormData(e.target).values()].map(Number)
    const attempt = await post('attempt',{quizId:snapshot.quiz.uuid,answers})
    historyData.attempts.unshift(attempt)
    snapshot.attempt = attempt
    if (snapshot === activeQuiz && tab === 'quiz') { tutor(); $('#content').scrollTop = 0 }
    render()
    return '已保存答题记录。'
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
  const button = e.target.closest('[data-a]')
  if (!e.target.closest('aside')) document.body.classList.remove('expanded')
  if (!button) return
  const [action,id,n] = button.dataset.a.split(':')
  if (action !== 'menu') document.body.classList.remove('expanded')
  switch (action) {
    case 'menu': document.body.classList.add('expanded'); break
    case 'go': go(id); break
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
    case 'record': case 'goto': case 'attempt': case 'ref': {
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
      }
      else openReader(current.id,hit)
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
  ;[library,historyData] = await Promise.all([request('/api/library'), request('/api/history')])
  selected = new Set(prefs.selected?.filter(item) ?? library.items.map(i => i.id))
  configure()
  render()
  refreshProgress()
})
