const levels = { unassessed: '未测', needs_work: '待巩固', passed: '初步通过', verified: '隔日通过' }
const profileKey = 'knowflow-learner'

function learner() {
  try { if (localStorage.getItem(profileKey) === 'peer') return 'peer' } catch {}
  return 'me'
}

function nextStep({ activeId, tasks: [task], diagnosis, mastery }) {
  if (activeId) return { ready: true, label: '继续练习', note: '题组未提交' }
  if (task && task.available !== false) {
    if (task.ready) return task.kind === 'retry'
      ? { ready: true, label: '立即重练' }
      : { ready: true, label: '开始复习', note: '次日复习已到期' }
    const due = new Date(task.dueAt)
    return { dueAt: task.dueAt, label: '查看安排', note: (due.getMonth() + 1) + '月' + due.getDate() + '日复习' }
  }
  if (diagnosis?.available && !diagnosis.childId) return diagnosis.stage === 'done'
    ? { ready: true, label: '换例复测', note: '诊断已完成' }
    : { ready: true, label: '继续诊断', note: diagnosis.stage === 'followup' ? '待追问' : '待首答' }
  if (task?.available === false || diagnosis?.available === false) {
    return { label: '查看记录', note: '原资料已失效' }
  }
  return { label: mastery.level === 'unassessed' ? '去练习' : '查看记录' }
}

function element(tag, text) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  return node
}

function skillLink({ id, title, mastery, step }) {
  const link = element('a')
  link.href = '/classic?skill=' + encodeURIComponent(id) + '#reviews'
  if (step.ready) link.className = 'ready'
  const details = [levels[mastery.level]]
  if (Number.isInteger(mastery.score)) details.push('首次\u00a0' + mastery.score + '/3')
  if (step.note) details.push(step.note)
  const info = element('div')
  info.append(element('strong', title), element('span', details.join(' · ')))
  link.append(info, element('span', step.label))
  return link
}

// Keep this panel independent of workspace drafts and the demo's simulated records.
export function watchReviews(panel, title) {
  panel.className = 'real-review'
  panel.setAttribute('aria-live', 'polite')
  let revision = 0, timer, profile
  async function refresh() {
    clearTimeout(timer)
    const token = ++revision
    if (document.hidden) return
    const owner = learner()
    if (profile !== owner) {
      profile = owner
      panel.replaceChildren()
    }
    const header = element('div')
    const summary = element('span', owner === 'peer' ? '档案 B' : '档案 A')
    header.append(element('h3', title), summary)
    const list = element('div')
    try {
      const response = await fetch('/api/reviews?learner=' + owner, { cache: 'no-store' })
      if (!response.ok) throw Error()
      const data = await response.json()
      if (token !== revision) return
      const skills = data.skills ?? [{ ...data, id: 'selection-sort-stability', title: '排序稳定性' }]
      const entries = skills.map(skill => ({ ...skill, step: nextStep(skill) }))
      const priority = ({ step }) => step.ready ? 0 : step.dueAt ? 1 : 2
      entries.sort((a, b) => priority(a) - priority(b))
      const ready = entries.filter(entry => entry.step.ready).length
      if (ready) summary.append(' · ' + ready + ' 项待办')
      list.append(...entries.map(skillLink))
      const tomorrow = new Date(data.now)
      let next = tomorrow.setHours(24, 0, 0, 0)
      for (const { step } of entries) {
        if (step.dueAt > data.now) next = Math.min(next, step.dueAt)
      }
      if (Number.isFinite(next)) timer = setTimeout(refresh, Math.max(1000, next - data.now + 100))
    } catch {
      if (token !== revision) return
      const fallback = element('a')
      fallback.href = '/classic#reviews'
      fallback.append(element('strong', '暂时无法读取进度'), element('span', '进入练习'))
      list.append(fallback)
    }
    if (!header.isEqualNode(panel.firstElementChild) || !list.isEqualNode(panel.lastElementChild)) {
      panel.replaceChildren(header, list)
    }
  }
  document.addEventListener('visibilitychange', refresh)
  window.addEventListener('pageshow', event => { if (event.persisted) refresh() })
  window.addEventListener('storage', event => { if (event.key === profileKey || event.key === null) refresh() })
  refresh()
  return refresh
}
