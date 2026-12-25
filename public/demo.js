'use strict'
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
const face = `<svg width="36" height="36" viewBox="0 0 40 40"><circle cx="20" cy="20" r="20" fill="#c9d3ff"/><path d="M6 35Q19 21 34 35Q21 45 6 35" fill="#303052"/><path fill="#ffca94" d="M12 16h17v7q-2 8-9 7t-8-14"/><path d="M12 22Q3 12 13 10q5-9 12-3 11 1 4 12l-4-5q-3 4-11 3z" fill="#272340"/><path d="M17 20v2m8-2v2m-6 3q2 2 4 0" fill="none" stroke="#322539" stroke-width="1.5"/></svg>`
const esc = s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
const btn=(a,t,c='',label='')=>`<button type="button" data-a="${a}" class="${c}" ${label?'title="'+label+'" aria-label="'+label+'"':''}>${t}</button>`
// Mock record: title, source, format, topic, question, explanation, A, B, formula, search aliases.
const lessons=[
 ['自注意力机制详解','CS224N · 自然语言处理','video','Transformer', 'Q、K、V 分别做什么？','Q 提出查询，K 参与匹配，V 提供待汇聚的信息。','Q 负责存储最终答案','Q 用于匹配 K','softmax(QKᵀ / √dₖ) V','注意力 attention 查询 键 值'],
 ['多头注意力与并行计算','Attention Is All You Need','pdf','Transformer','多个头为什么不直接共享同一投影？','独立投影让每个头有机会学习不同的关系，例如句法与指代。','为了捕捉不同子空间的关联','为了复制相同权重','Concat(head₁, …, headₕ) Wᴼ','multi-head 论文 注意力机制'],
 ['反向传播的链式法则','深度学习基础 · 李宏毅','video','深度学习','梯度如何穿过连续的复合函数？','沿路径乘上局部导数，多条路径的贡献再相加。','将所有局部导数相加','沿路径相乘','∂L/∂x = ∂L/∂y · ∂y/∂x','梯度 求导 backprop'],
 ['矩阵分解与奇异值','线性代数及其应用','pdf','线性代数','截断 SVD 优先保留什么？','大的奇异值保留了矩阵的主要能量。','最大的奇异值','最小的奇异值','A = U Σ Vᵀ','svd 降维 矩阵'],
 ['位置编码的直觉','图解 Transformer','video','Transformer','位置编码补充了哪种信息？','不带位置的自注意力无法区分词序，加入编码能表达顺序。','词频统计','序列顺序','xᵢ = embeddingᵢ + PEᵢ','顺序 位置 编码'],
 ['梯度下降与学习率','神经网络与深度学习','pdf','深度学习','学习率过大会发生什么？','更新步长太大时可能跨过最优点，反复震荡。','可能震荡甚至发散','一定加速收敛','θ ← θ − η ∇L','优化 梯度']
]
const initial=()=>({name:'林同学',done:[5],saved:[1],due:[3,4,5],pos:{0:754},added:[],history:[],read:false})
let s=JSON.parse(localStorage.getItem('knowflow-ui-v1')||'null')||initial()
lessons.push(...s.added)
lessons.forEach(l=>{l[10]??=[1,0,1,0,1,0][lessons.findIndex(base=>base[4]===l[4])]})
const save=()=>localStorage.setItem('knowflow-ui-v1',JSON.stringify(s))
const ids=()=>lessons.map((_,i)=>i)
const nav=['学习首页','资料库','学习路径','智能复习','我的收藏','AI 伴学']
const topics=['Transformer','深度学习','线性代数']
let page=0,hero=0,filter=0,week=0,topic='',active=0,playing=false,review=false,timer
const modal=$('dialog')
let refreshAfterDialog=false
const minute=n=>String(n).padStart(2,'0')
const stamp=n=>minute(Math.floor(n/60))+':'+minute(n%60)
const pdf=i=>lessons[i][2]==='pdf'
const pos=i=>s.pos[i]??0
const loc=(i,n=pos(i))=>pdf(i)?'第 '+(n+1)+' 页':stamp(n)
const limit=i=>pdf(i)?12:1200
const progress=i=>s.done.includes(i)?100:Math.round(pos(i)/limit(i)*100)
// Keep real practice separate from the simulated tasks and scores in s.
const realReview=location.protocol==='file:'?null:document.createElement('a')
let reviewRequest=0,reviewTimer
async function refreshRealReview(){
 if(!realReview||document.hidden)return
 clearTimeout(reviewTimer)
 const version=++reviewRequest
 const learner=localStorage.getItem('knowflow-learner')==='peer'?'peer':'me'
 const profile=learner==='peer'?'B':'A'
 let label='查看进度',info='简单选择排序',ready=false
 try{
  const response=await fetch('/api/reviews?learner='+learner,{cache:'no-store'})
  if(!response.ok)throw new Error()
  const {mastery,tasks,activeId,now}=await response.json()
  if(version!==reviewRequest)return
  const task=tasks[0]
  const level={unassessed:'未测',needs_work:'待巩固',passed:'初步通过',verified:'隔日通过'}[mastery.level]
  info+=' · '+level
  if(!activeId&&task?.available===false){
   info+=' · 原资料已失效'
   label='查看记录'
  }else if(activeId||task?.ready){
   ready=true
   label=activeId?'继续练习':task.kind==='retry'?'立即重练':'开始复习'
   info+=activeId?' · 练习进行中':task.kind==='retry'?' · 本轮待重练':' · 次日复习已到期'
  }else if(task){
   const date=new Date(task.dueAt)
   info+=' · '+(date.getMonth()+1)+' 月 '+date.getDate()+' 日复习'
   label='查看安排'
   if(task.dueAt>now)reviewTimer=setTimeout(refreshRealReview,Math.max(1000,task.dueAt-now+100))
  }else if(mastery.level==='unassessed')label='去练习'
 }catch{
  if(version!==reviewRequest)return
  info='暂时无法读取复习安排'
  label='进入练习'
 }
 realReview.className='real-review'+(ready?' ready':'')
 realReview.href='/classic#reviews'
 realReview.innerHTML=`<div><strong>真实课件 · 档案 ${profile}</strong><span>${esc(info)}</span></div><span>${label}${ic('arrow',16)}</span>`
}
function toast(t){
 $('output').textContent=t
 $('output').classList.add('show')
 clearTimeout(timer)
 timer=setTimeout(()=>$('output').classList.remove('show'),2200)
}
function side(){
 $('aside').innerHTML=`<div class="brand">${logo}KnowFlow</div>
 ${location.protocol === 'file:' ? '' : '<a class="classic-link" href="/classic">真实课件练习 <span aria-hidden="true">→</span></a>'}
 <small>学习空间 · 示例</small>
 ${nav.map((n,i)=>btn('nav:'+i,ic(['grid','folder','path','review','save','star'][i])+n+(i===3&&s.due.length?'<em>'+s.due.length+'</em>':''),!topic&&page===i?'on':'')).join('')}
 <small>我的专题</small>
 ${topics.map((t,i)=>btn('topic:'+i,'<i class="point p'+i+'"></i>'+t,t===topic?'on':'')).join('')}
 <div class="foot">${btn('settings',ic('settings')+'学习设置')}${btn('settings',face+'<strong>'+esc(s.name)+'</strong>'+ic('more'),'user')}</div>`
}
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
function banner(){
 const i=hero,l=lessons[i]
 return `<section class="hero h${i}">${waves()}<div class="heroText">
 <span class="badge">${ic(l[2],16)} ${pos(i)?'继续上次学习':'推荐学习'}</span>
 <h2>${l[0]}</h2><p>${l[1]}　 /　${l[3]}</p>
 <div class="flex track"><progress max="100" value="${progress(i)}"></progress>${loc(i)} / ${pdf(i)?'13 页':'20:00'}</div>
 <div class="flex">${btn('learn:'+i,ic('play',15,true)+'继续学习','white')}${bookmark(i)}</div></div>
 <div class="dots">${[0,1,2].map(k=>btn('hero:'+k,'',k===hero?'selected':'','切换至'+lessons[k][0])).join('')}</div></section>`
}
const bookmarkLabel=saved=>saved?'取消收藏':'收藏'
function bookmark(i){
 const saved=s.saved.includes(i),label=bookmarkLabel(saved)
 return `<button type="button" class="bookmark" data-a="save:${i}" aria-pressed="${saved}" title="${label}" aria-label="${label}">${ic('save',18,saved)}</button>`
}
function toggleBookmark(i){
 const saved=!s.saved.includes(i),label=bookmarkLabel(saved)
 s.saved=saved?[i,...s.saved]:s.saved.filter(n=>n!==i)
 save()
 const selector='[data-a="save:'+i+'"]'
 for(const button of document.querySelectorAll(selector)){
  button.title=label
  button.setAttribute('aria-label',label)
  button.setAttribute('aria-pressed',String(saved))
  button.querySelector('svg').setAttribute('fill',saved?'currentColor':'none')
 }
 if(page===4){
  const group=$('main .group'),heading=group.querySelector('h3')
  heading.textContent='收藏片段 · '+s.saved.length
  if(saved){
   group.querySelector('.empty')?.remove()
   heading.parentElement.insertAdjacentHTML('afterend',row(i))
  }else{
   const removed=group.querySelector(selector).closest('.row')
   const adjacent=removed.nextElementSibling||removed.previousElementSibling
   removed.remove()
   if(!s.saved.length)group.insertAdjacentHTML('beforeend',empty())
   heading.tabIndex=-1
   if(!modal.open){
    const target=adjacent.querySelector('.bookmark')||heading
    target.focus()
   }
  }
 }
 if(!modal.open)toast(saved?'已加入我的收藏':'已取消收藏')
}
function activity(){
 const hours=week?[27,51,30,40,54,33,49]:[36,62,43,76,52,68,48+s.history.length*2]
 const total=hours.reduce((a,b)=>a+b)
 const day=new Date().getDay()||7
 return `<section class="panel stats"><div class="flex spread"><h3>学习概览</h3>${btn('week',(week?'前 7 天':'近 7 天')+ic('down',14),'quiet')}</div>
 <div class="numbers"><div><b>${Math.floor(total/60)}</b> 小时 <b>${total%60}</b> 分钟<p>学习时长</p></div>
 <div><b>${week?5:12}</b> 天 <span>🔥</span><p>连续学习</p></div></div>
 <div class="bars">${hours.map((h,k)=>`<div tabindex="0" data-tip="${h} 分钟"><div><i data-height="${h/Math.max(85,...hours)*100}%"></i></div>${!week&&k===6?'今':'日一二三四五六'[(day+k+1)%7]}</div>`).join('')}</div></section>`
}
function art(i){
 let shapes=''
 for(let j=0;j<30;j++){
 const r=j*6
 shapes+=i%3===0?`<ellipse rx="32" ry="12" transform="rotate(${r}) translate(10 0)"/>`:i%3===1?`<rect width="43" height="43" rx="6" transform="translate(-21 ${-35+j}) rotate(${j*2} 21 21)"/>`:`<ellipse rx="36" ry="17" transform="rotate(-32) translate(0 ${j-15}) rotate(${j*3})"/>`
 }
 return `<span class="cover c${i%4}"><svg viewBox="0 0 124 84"><g transform="translate(62 42)" stroke="white" stroke-width=".65" opacity=".83" fill="none">${shapes}</g></svg>${ic(lessons[i][2],15)}</span>`
}
function row(i){
 const l=lessons[i],done=s.done.includes(i)
 return `<div class="row">${btn('learn:'+i,art(i)+`<div class="desc"><strong>${esc(l[0])}</strong><p>${esc(l[1])}</p><div class="flex meta"><span class="tag t${i%3}">${pdf(i)?'PDF':'视频'}</span>${ic('time',14)} ${pdf(i)?'13 页':'20 分钟'}${s.due.includes(i)?' · 待复习':''}</div></div>`,'lesson')}
 ${page===0?btn('done:'+i,done?ic('check',14):'','circle '+(done?'done':''),done?'标为未完成':'标为完成'):bookmark(i)}</div>`
}
function tasks(){
 const list=[...ids().slice(6).reverse(),0,1,2,5]
 const count=list.filter(i=>s.done.includes(i)).length
 return `<section class="panel tasks"><div class="flex spread"><h3>今日任务 <small>${count} / ${list.length}</small></h3><div class="tabs">${['全部','待完成','已完成'].map((t,k)=>btn('filter:'+k,t,k===filter?'on':'')).join('')}</div></div>
 ${list.filter(i=>!filter||s.done.includes(i)===(filter===2)).map(row).join('')||empty()}</section>`
}
const empty=()=>'<p class="empty">这里暂时没有内容</p>'
function recall(){
 return `<section class="panel recall"><div class="cards"><div>${ic('layers',38)}</div></div><h3>智能复习</h3>
 <div class="count"><b>${s.due.length}</b> 个知识点待复习</div><p>根据遗忘曲线为你安排</p>
 ${s.due.length?btn('review:'+s.due[0],'开始复习'+ic('arrow',16),'primary'):btn('nav:3','查看复习记录','primary')}</section>`
}
function render(){
 refreshAfterDialog=false
 side()
 const d=new Date(),h=d.getHours()
 const title=topic||nav[page]
 $('main').innerHTML=`<header><div class="flex">${btn('menu',ic('menu'),'mobile','导航')}<div><h1>${page?title:(h<6?'夜深了':h<12?'上午好':h<18?'下午好':'晚上好')+'，'+esc(s.name)+' <span>👋</span>'}</h1>
 <p>${page?["","管理你的多模态学习材料",'根据可用时间和掌握度安排学习顺序','按记忆状态安排下一次练习','随时回到收藏的学习片段','根据当前知识点提供提示'][page]:`${d.getMonth()+1} 月 ${d.getDate()} 日　星期${'日一二三四五六'[d.getDay()]}　·　${realReview?'示例学习空间':'今天也要保持好奇心'}`}</p></div></div>
 <div class="flex tools">${btn('search',ic('search')+'<span>搜索资料、知识点</span><kbd>Ctrl K</kbd>','search','搜索')}${btn('bell',ic('bell',21),s.read?'bell':'bell unread','通知')}${btn('import',ic('plus')+'<span>导入资料</span>','primary','导入资料')}</div></header>
 ${page?subpage():`<div class="layout">${banner()}${activity()}${tasks()}<div class="rail">${recall()}<section class="panel"><div class="flex spread"><h3>掌握度</h3>${btn('nav:2','学习路径'+ic('right',14),'quiet')}</div>${topics.map((t,k)=>btn('topic:'+k,`<i class="point p${k}"></i>${t}<progress value="${mastery(t)}" max="100"></progress>${mastery(t)}%`,'skill')).join('')}</section></div></div>`}`
 document.querySelectorAll(".bars i").forEach(el=>el.style.height=el.dataset.height)
 if(!page&&realReview)$('main header').after(realReview)
}

function mastery(t){
 const list=ids().filter(i=>lessons[i][3]===t)
 return Math.round(list.reduce((a,i)=>a+scoreFor(i),0)/list.length)
}

function subpage(){
 let list=ids()
 if(topic)list=list.filter(i=>lessons[i][3]===topic)
 if(page===4)list=s.saved
 if(page===3)list=s.due
 if(page===5)return companion()
 if(page===2)return planner()
 return `<section class="panel group"><div class="flex spread"><h3>${page===3?'等待复习':page===4?'收藏片段':'全部资料'} · ${list.length}</h3>
 ${page===3&&list.length?btn('review:'+list[0],'开始复习','primary'):btn('search',ic('search')+'检索','quiet')}</div>
 ${list.map(row).join('')||empty()}</section>`+(page===3?`<section class="panel"><h3>学习记录与复习安排</h3>${s.history.map(e=>`<div class="row spread"><div>${esc(lessons[e.i][0])}<p>${e.correct?'回答正确':'需要巩固'} · 掌握度 ${e.score}% · ${e.next}</p></div>${btn('learn:'+e.i,'回看出处','outline')}</div>`).join('')||empty()}</section>`:'')
}
function openBox(title,body,wide=false){
 playing=false
 modal.className=wide?'wide':''
 modal.innerHTML=`<div class="flex spread heading"><h3>${title}</h3>${btn('close',ic('close'),'bookmark','关闭')}</div>${body}`
 if(!modal.open)modal.showModal()
 modal.scrollTop=0
}
function search(){
 openBox('搜索学习空间','<input type="search" autofocus placeholder="试试「梯度」、「查询」或「降维」"><div id="matches"></div>')
 const input=$('dialog input')
 function match(){
  const q=input.value.toLowerCase().trim()
  const hits=ids().filter(i=>lessons[i].join(" ").toLowerCase().includes(q))
  const notes=q?memory(q):""
  $("#matches").innerHTML=(notes+hits.map(row).join(""))||empty()
 }
 input.oninput=match
 input.focus()
 match()
}
function uploader(){
 openBox('导入资料',`<form id="upload"><label class="drop">${ic('folder',38)}<strong>选择或拖入本地资料</strong>PDF · MP4 · WebM<input type="file" accept=".pdf,.mp4,.webm"></label>
 <p>演示模式只读取文件名，不上传文件。自动分段和题目使用所选专题的示例内容。</p>
 <label>资料名称<input name="title" required maxlength="55" placeholder="也可直接填写名称，试用模拟导入"></label>
 <div class="flex"><select aria-label="类型" name="type"><option value="video">视频</option><option value="pdf">PDF</option></select>
 <select aria-label="专题" name="topic">${topics.map(t=>'<option>'+t+'</option>').join('')}</select></div>
 <button class="primary">生成学习片段并加入今日任务</button></form>`)
 const f=$('#upload'),file=$('.drop input')
 file.onchange=()=>{
  const name=file.files[0]?.name
  if(!name)return
  f.elements.title.value=name
  f.elements.type.value=/\.pdf$/i.test(name)?'pdf':'video'
  $('.drop strong').textContent=name
 }
 f.onsubmit=e=>{
  e.preventDefault()
  const data=new FormData(f),base=lessons[[0,2,3][topics.indexOf(data.get('topic'))]]
  const l=[data.get('title'),'模拟解析 · '+base[0],data.get('type'),...base.slice(3)]
  s.added.push(l);lessons.push(l);save()
  filter=0;go(0);toast('已生成 3 个示例片段')
 }
}
function go(n,t=''){
 modal.close()
 page=n;topic=t;render()
 document.body.classList.remove('expanded')
 window.scrollTo(0,0)
}
const segment=i=>Math.min(2,Math.floor(pos(i)*3/limit(i)))
const chapters=['建立直觉','核心推导','理解自测']
function slide(i){
 const l=lessons[i],k=segment(i)
 return `<small>${loc(i)}　 /　${chapters[k]}</small><strong>${k===1?l[8]:l[4]}</strong>${diagram(i)}<span>${k===0?'想一想：'+l[0].slice(0,18).replaceAll('<','&lt;'):k===1?l[5]:'用自己的话解释 '+l[8]}</span>`
}
function learn(i){
 active=i;review=false
 const l=lessons[i]
 openBox(esc(l[0]),`<div class="studio"><div><div class="slide">${slide(i)}</div>
 <div class="flex controls">${pdf(i)?'PDF':btn('play',ic('play',17,true),'bookmark','播放或暂停')}<input type="range" aria-label="学习位置" min="0" max="${limit(i)}" value="${pos(i)}"><small id="position">${loc(i)}</small>${bookmark(i)}</div>
 <p>${esc(l[1])} · 模拟${pdf(i)?'课件':'视频'}</p>
 <div class="chapterList">${chapters.map((c,k)=>btn('seek:'+k,`${pdf(i)?'P. '+(1+k*4):stamp(k*400)}　${c}`,segment(i)===k?'on':'')).join('')}</div></div>
 <div class="chat"><h3 class="flex">${ic('star')} AI 伴学 <small>模拟</small></h3><div id="thread"><p>针对当前${pdf(i)?'页':'画面'}提问，或通过一道题检测理解。</p></div>
 <div class="flex">${btn('explain','解释当前帧','outline')}${btn('quiz','出一道题','primary')}</div>
 <form id="ask"><input aria-label="提问" placeholder="输入你的问题…" required maxlength="160"><button class="bookmark" aria-label="发送">${ic('arrow')}</button></form></div></div>${page===2&&cursor>=0?btn("stop:"+(cursor+1),cursor+1===route.length?"结束路径":"下一个片段 "+(cursor+2)+" / "+route.length,"primary next"):""}`,true)
 $('.controls input').oninput=e=>seek(+e.target.value)
 $('#ask').onsubmit=e=>{e.preventDefault();ask($('#ask input').value);$('#ask input').value=''}
}
function seek(n){
 if(page===0||page===2)refreshAfterDialog=true
 s.pos[active]=n
 $('.slide').innerHTML=slide(active)
 $('#position').textContent=loc(active)
 $('.controls input').value=n
 document.querySelectorAll('.chapterList button').forEach((el,k)=>el.classList.toggle('on',k===segment(active)))
 save()
 if(n===limit(active)&&playing)togglePlay()
}
function togglePlay(){
 if(!playing&&pos(active)===limit(active))seek(0)
 playing=!playing
 $('[data-a="play"]').innerHTML=ic(playing?'pause':'play',17,true)
}
setInterval(()=>{if(playing)seek(pos(active)+1)},1000)
function ask(q){
 if(page===5)refreshAfterDialog=true
 const l=lessons[active],k=segment(active),thread=$('#thread')
 const answer=/公式|推导/.test(q)?l[8]+'。'+l[5]:/题|考/.test(q)?l[4]:[l[4]+' '+l[5],l[8]+'。'+l[5],'自测提示：'+l[5]][k]
 s.notes.unshift({i:active,q,answer,at:pos(active)})
 save()
 thread.insertAdjacentHTML('beforeend',`<div class="question">${esc(q)}</div><div class="answer">${answer}<br>${btn('jump:'+pos(active),ic('time',14)+loc(active)+' · '+chapters[k],'quiet')}</div>`)
 thread.scrollTop=thread.scrollHeight
}
function quiz(i){
 active=i
 const l=lessons[i]
 openBox(review?'智能复习':'随堂检测',`<p>${esc(l[0])} · ${loc(i)}</p><h3 class="prompt">${l[4]}</h3>
 ${[0,1].map(k=>btn('answer:'+k,(k?'B　':'A　')+l[6+k],'option outline')).join('')}<div id="result"></div>
 ${btn('learn:'+i,'回到学习室','quiet')}`)
}
function answer(k){
 const i=active,l=lessons[i],right=l[10]
 const correct=k===right
 document.querySelectorAll('.option').forEach((el,j)=>{el.disabled=true;el.classList.add(j===right?'good':'bad')})
 const prev=scoreFor(i)
 const score=Math.min(100,Math.max(10,prev+(correct?20:-10)))
 const days=correct?(score>=90?7:3):0
 const next=days?new Date(Date.now()+days*86400000).toLocaleDateString("zh-CN")+" 复习":'本轮重练'
 s.history.unshift({i,correct,score,next,at:Date.now(),days})
 s.due=s.due.filter(n=>n!==i)
 if(!correct)s.due.push(i)
 if(correct&&!s.done.includes(i))s.done.push(i)
 save()
 if(page===2)refreshAfterDialog=true
 else render()
 $('#result').innerHTML=`<strong>${correct?'回答正确！':'再想一想'}</strong><p>${l[5]}</p><p>掌握度 ${prev}% → ${score}% · ${next}</p>
 ${review&&s.due.length?btn('review:'+s.due[0],'继续复习','primary'):btn('nav:3','查看学习记录','primary')}`
}
function settings(){
 openBox('学习设置',`<form id="settings"><label>昵称<input required maxlength="8" value="${esc(s.name)}"></label><button class="primary">保存设置</button></form>
 <p>演示数据保存在本机浏览器中。</p>${btn('reset','恢复初始演示数据','quiet')}`)
 $('#settings').onsubmit=e=>{e.preventDefault();s.name=$('#settings input').value;save();modal.close();render()}
}
const actions={
 menu:()=>document.body.classList.toggle('expanded'),
 nav:n=>go(n),topic:n=>go(1,topics[n]),
 close:()=>modal.close(),hero:n=>{hero=n;render()},week:()=>{week=1-week;render()},
 filter:n=>{filter=n;render()},learn,search,settings,import:uploader,
 save:toggleBookmark,
 done:i=>{
  s.done=s.done.includes(i)?s.done.filter(n=>n!==i):[...s.done,i]
  save();if(page!==2)render()
 },
 bell:()=>{s.read=true;save();render();openBox('学习通知',`<p>今天还有 ${s.due.length} 个知识点需要复习。</p>${btn('nav:3','查看复习计划'+ic('arrow'),'primary')}`)},
 reset:()=>{if(confirm('清空本地演示记录和模拟导入的资料？')){localStorage.removeItem('knowflow-ui-v1');location.reload()}},
 seek:n=>seek(n*limit(active)/3),jump:seek,play:togglePlay,explain:()=>ask('解释当前帧'),
 quiz:()=>quiz(active),review:i=>{review=true;quiz(i)},answer
}
document.addEventListener('click',e=>{
 const el=e.target.closest('[data-a]')
 if(!el){
  if(!e.target.closest('aside'))document.body.classList.remove('expanded')
  if(e.target===modal&& (e.offsetX<0||e.offsetY<0||e.offsetX>modal.offsetWidth||e.offsetY>modal.offsetHeight))modal.close()
  return
 }
 const [a,n]=el.dataset.a.split(':')
 actions[a](Number(n))
})
modal.onclose=()=>{
 playing=false
 if(refreshAfterDialog||page===2&&cursor>=0)render()
 cursor=-1
 // The dialog may have removed the saved row that opened it.
 if(page===4&&!modal.open&&(document.activeElement===document.body||modal.contains(document.activeElement))){
  $('main .group h3').focus()
 }
}
document.addEventListener('keydown',e=>{
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();search()}
 if(e.key==='Escape')document.body.classList.remove('expanded')
})


// Each stop is one source segment. Review mistakes take priority over new material.
let budget=20, focus=-1, route=[], cursor=-1
function scoreFor(i){
 return s.history.find(e=>e.i===i)?.score??(s.done.includes(i)?85:s.due.includes(i)?55:40)
}
function planner(){
 const list=ids().filter(i=>focus<0||lessons[i][3]===topics[focus])
 const priority=i=>scoreFor(i)-(s.due.includes(i)?60:0)
 list.sort((a,b)=>priority(a)-priority(b))
 let left=budget
 route=[]
 for(let level=0;level<3;level++){
  for(const i of list){
   const cost=pdf(i)?4:7
   if(cost>left)continue
   const k=((s.due.includes(i)?2:segment(i))+level)%3
   route.push({i,k,cost})
   left-=cost
  }
 }
 return `<section class="panel plan">
 <div class="flex spread"><h3 class="flex">${ic('star')} 个性化片段计划</h3>
 <div class="tabs">${[10,20,30].map(n=>btn('budget:'+n,n+' 分钟',budget===n?'on':'')).join('')}</div></div>
 <div class="choices">${['薄弱优先',...topics].map((t,k)=>btn('focus:'+(k-1),t,k-1===focus?'on':'outline')).join('')}</div>
 <div class="flex spread"><p>已选 ${route.length} 个片段 · 约 ${budget-left} 分钟</p>${btn('stop:0','开始路径'+ic('arrow',16),'primary')}</div></section>
 <section class="panel">${route.map(({i,k,cost},n)=>`<div class="step">
 <small>${minute(n+1)}</small><div><p>${s.due.includes(i)?'到期巩固':s.done.includes(i)?'回顾拓展':'补足基础'} · 掌握度 ${scoreFor(i)}% · ${cost} 分钟</p>
 ${btn('stop:'+n,art(i)+`<div class="desc"><strong>${esc(lessons[i][0])}</strong><p>${esc(lessons[i][1])}</p><span class="tag t0">${chapters[k]} · ${pdf(i)?'第 '+(4*k+1)+'–'+(k===2?13:4*k+4)+' 页':stamp(400*k)+' – '+stamp(400*(k+1))}</span></div>`,'lesson')}
 </div></div>`).join('')}</section>`
}
actions.budget=n=>{budget=n;render()}
actions.focus=n=>{focus=n;render()}
actions.stop=n=>{
 if(n>=route.length){modal.close();toast('已走完学习路径');return}
 const {i,k}=route[n]
 s.pos[i]=k*limit(i)/3
 save()
 cursor=n
 learn(i)
}
function refreshQueue(){
 for(const i of ids()){
  const last=s.history.find(e=>e.i===i)
  if(last&&Date.now()>=last.at+last.days*86400000&&!s.due.includes(i))s.due.push(i)
 }
}

// Store questions with their original source offset, independent of playback progress.
function memory(q=''){
 return s.notes.map(({i,at,q:question,answer},n)=>{
  if(![question,answer,lessons[i][0]].join(' ').toLowerCase().includes(q))return ''
  return `<article><strong>${esc(question)}</strong>
   <p>${esc(answer)}</p>
   ${btn('source:'+n,ic(lessons[i][2],15)+esc(lessons[i][0])+' · '+loc(i,at)+ic('arrow',15),'cite')}
   </article>`
 }).join('')
}
actions.source=n=>{
 const {i,at}=s.notes[n]
 if(page===0||page===2)refreshAfterDialog=true
 s.pos[i]=at
 save()
 learn(i)
}
function companion(){
 const weakest=ids().sort((a,b)=>scoreFor(a)-scoreFor(b))[0]
 const l=lessons[weakest]
 return `<div class="layout"><div class="rail">
 <section class="panel plan assistant">
 <h3 class="flex">${ic('star')} 下一步建议</h3>
 <p>「${esc(l[0])}」的掌握度为 ${scoreFor(weakest)}%，是目前的薄弱点。试着不看课件回答：</p>
 <h3>${l[4]}</h3>
 ${btn('learn:'+weakest,'回到片段','primary')}${btn('review:'+weakest,'试着回答','outline')}
 </section>
 <section class="panel"><h3>提问记忆 <small>${s.notes.length}</small></h3>
 ${memory()||'<p class="empty">在学习室提问后，这里会保留回答和原始出处。</p>'}</section></div>
 <section class="panel"><h3>选择资料提问</h3>${ids().map(i=>btn('learn:'+i,ic(lessons[i][2],17)+esc(lessons[i][0])+ic('right',15),'source')).join('')}</section></div>`
}
s.notes??=[]
refreshQueue()
if(realReview){
 refreshRealReview()
 document.addEventListener('visibilitychange',refreshRealReview)
 window.addEventListener('pageshow',event=>{if(event.persisted)refreshRealReview()})
 window.addEventListener('storage',event=>{if(event.key==='knowflow-learner')refreshRealReview()})
}
render()

function diagram(i){
 const flows=[
  ['Q · Kᵀ','Softmax','加权 V'],
  ['线性投影','多头并行','拼接投影'],
  ['输入 x','中间量 y','损失 L'],
  ['右旋转 Vᵀ','缩放 Σ','左旋转 U'],
  ['词向量','+ 位置编码','序列表示'],
  ['计算梯度','缩放步长','更新参数']
 ]
 const flow=flows[lessons.findIndex(l=>l[4]===lessons[i][4])]
 const phase=Math.floor(pos(i)/(pdf(i)?1:4))%3
 return '<div class="flow">'+flow.map((v,n)=>(n?ic('arrow',16):'')+'<span class="'+(phase===n?'lit':'')+'">'+v+'</span>').join('')+'</div>'
}
