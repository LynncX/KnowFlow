// Only the visible summary page owns DOM nodes. Keep a bounded set of recent details.
const limit = 30;
const labels = { first: '待作答', followup: '待追问', done: '已完成' };
const compare = (a, b) => b.updated - a.updated || b.position - a.position;

function summary(session) {
  const { sessionId, kind, title, source, stage, updated, available, cursor, position } = session;
  return { sessionId, kind, title, source, stage, updated, available, cursor, position, skill: session.skill,
    score: session.attempts[0]?.outcome?.score, attemptCount: session.attempts.length,
    recommendationTitle: session.recommendation?.title };
}

export function createHistory({ $, el, button, hint, request, navigate, time }) {
  const list = $('sessions'), prev = $('history-prev'), next = $('history-next');
  const rows = new Map(), details = new Map(), filter = $('history-skill');
  let scope = '';
  const titles = new Map();
  function setTopics(skills) {
    if (titles.size === skills.length && skills.every(s => titles.get(s.id) === s.title)) return;
    titles.clear();
    for (const skill of skills) titles.set(skill.id, skill.title);
    filter.replaceChildren(new Option('全部记录', ''), ...skills.map(s => new Option(s.title, s.id)));
    filter.value = scope;
    for (const session of sessions) {
      const row = rows.get(session.sessionId);
      if (row) updateRow(row, session);
    }
  }
  let learner, sessions = [], cursors = [null], nextCursor, active, stale = false, version = 0;

  function remember(session) {
    if (!session || session.learner !== learner) return;
    const parent = details.get(session.parentId);
    if (parent) parent.child = { sessionId: session.sessionId, stage: session.stage };
    details.delete(session.sessionId);
    details.set(session.sessionId, session);
    if (details.size > limit) details.delete(details.keys().next().value);
  }
  function select(id) {
    rows.get(active)?.removeAttribute('aria-current');
    active = id;
    rows.get(id)?.setAttribute('aria-current', 'true');
  }
  function updateRow(row, session) {
    const label = session.kind === 'assessment'
      ? session.title + ' · ' + (session.score == null ? '待作答' : session.score + '/3')
      : session.recommendationTitle || labels[session.stage];
    const source = session.source.name +
      ' · ' + (titles.get(session.skill) ?? (session.skill ? session.title : 'AI 检测')) + (session.available ? '' : ' · 出处失效');
    [label, source, time(session.updated)].forEach((text, i) => {
      if (row.children[i].textContent !== text) row.children[i].textContent = text;
    });
  }
  function render() {
    const visible = new Set(sessions.map(s => s.sessionId));
    for (const [id, row] of rows) if (!visible.has(id)) {
      row.remove();
      rows.delete(id);
    }
    if (!sessions.length) list.replaceChildren(hint('还没有练习。开始后，题目和每一次提交会保存在这里。'));
    else list.querySelector('.hint')?.remove();
    sessions.forEach((session, index) => {
      const id = session.sessionId;
      let row = rows.get(id);
      if (!row) {
        row = button('', () => navigate(id));
        row.dataset.id = id;
        row.append(el('strong'), el('span'), el('small'));
        rows.set(id, row);
      }
      updateRow(row, session);
      if (list.children[index] !== row) list.insertBefore(row, list.children[index] ?? null);
    });
    select(active);
    prev.hidden = cursors.length === 1;
    next.hidden = !nextCursor;
    $('count').textContent = (nextCursor || !prev.hidden ? '第 ' + cursors.length + ' 页 · ' : '') + sessions.length + ' 轮';
    $('history-message').replaceChildren();
  }
  const read = (owner, cursor, detail = false, topic = scope) => request('/api/practice?learner=' + owner +
    '&view=summary&limit=' + limit + (topic ? '&skill=' + encodeURIComponent(topic) : '') +
    (cursor ? '&cursor=' + encodeURIComponent(cursor) : detail ? '' : '&includeDetail=0'));

  function apply(data, path) {
    sessions = data.sessions;
    cursors = path;
    nextCursor = data.nextCursor;
    stale = false;
    for (const s of sessions) {
      const old = details.get(s.sessionId);
      if (old && (old.updated !== s.updated || old.available !== s.available || old.attempts.length !== s.attemptCount)) {
        details.delete(s.sessionId);
      }
    }
    list.scrollTop = 0;
    render();
  }
  function reset(owner, data) {
    version++;
    learner = owner;
    filter.value = scope = '';
    setTopics(data.review?.skills ?? []);
    details.clear();
    apply(data, [null]);
    remember(data.detail);
  }
  function retry(message, action) {
    $('history-message').replaceChildren(hint(message), button('重新读取', action));
  }
  async function turn(path, target = scope) {
    const token = ++version;
    try {
      const data = await read(learner, path.at(-1), false, target);
      if (token !== version) return;
      filter.value = scope = target;
      if (!data.sessions.length && path.length > 1) return turn([null]);
      apply(data, path);
    } catch {
      if (token === version) {
        filter.value = scope;
        retry('读取记录失败，已保留当前页。', () => turn(path, target));
      }
    }
  }
  filter.onchange = () => turn([null], filter.value);
  prev.onclick = () => turn(cursors.slice(0, -1));
  next.onclick = () => turn([...cursors, nextCursor]);

  // POST already contains the latest detail. A change outside page one invalidates the cursor chain.
  async function merge(session) {
    const token = ++version;
    remember(session);
    filter.value = scope;
    if (scope && scope !== session.skill) return;
    const entry = summary(session);
    const ordered = [entry, ...sessions.filter(s => s.sessionId !== entry.sessionId)].sort(compare);
    if (scope || stale || cursors.length > 1 || ordered[0] !== entry) {
      stale = true;
      try {
        const data = await read(learner);
        if (token !== version) return;
        apply(data, [null]);
        return data.review;
      } catch {
        if (token === version) retry('作答已保存，记录列表暂不可用。', () => turn([null]));
      }
    } else {
      sessions = ordered.slice(0, limit);
      nextCursor = (nextCursor || ordered.length > limit) ? sessions.at(-1).cursor : null;
      render();
    }
  }
  function invalidate() {
    details.clear();
    filter.value = scope;
    stale = true;
    version++;
  }
  function reconcile(session) {
    remember(session);
    const index = sessions.findIndex(s => s.sessionId === session.sessionId);
    if (index < 0) return;
    sessions[index] = summary(session);
    updateRow(rows.get(session.sessionId), sessions[index]);
  }
  return { initial: owner => read(owner, null, true, ''), reset, select, merge, invalidate, reconcile, remember, setTopics,
    get: id => details.get(id) };
}
