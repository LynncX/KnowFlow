import { createHistory } from './history.js';

// The server owns the question version, grading, and the link to the imported file.
export function createPractice({ $, el, button, request, post, task, status, isBusy,
    start, closeStudy, clock, currentPage, reading, aiOptions, findItem, refreshLibrary }) {
  const panel = $('exercise'), picker = $('learner');
  const stages = { first: '待作答', followup: '待追问', done: '已完成' };
  const time = ms => new Date(ms).toLocaleString('zh-CN', { hour12: false });
  const levels = { unassessed: '未测', needs_work: '待巩固', passed: '初步通过', verified: '隔日通过' };
  const grades = { first: '首答', followup: '追问', correction: '订正' };
  let owner = 'me', review, refreshTimer, revision = 0, queueAvailable = true;
  let preferred = new URLSearchParams(location.search).get('skill');
  const topic = id => review?.skills.find(entry => entry.id === id);
  let current, selection = 0, verification = 0;
  try { if (localStorage.getItem('knowflow-learner') === 'peer') owner = 'peer'; } catch {}
  picker.value = owner;

  function revealPractice() {
    $('practice').focus({ preventScroll: true });
    $('practice').scrollIntoView({ block: 'start' });
  }
  $('return-practice').onclick = revealPractice;

  function hint(text) {
    const p = el('p', text);
    p.className = 'hint';
    return p;
  }
  function showPanel(title, phase) {
    $('practice-title').textContent = title;
    $('phase').textContent = phase;
    panel.replaceChildren();
    $('use-page')?.remove();
  }
  function primary(text, action) {
    const b = action ? button(text, action) : el('button', text);
    b.className = 'primary';
    return b;
  }
  const history = createHistory({ $, el, button, hint, request, navigate, time });
  const detail = id => request('/api/practice/' + encodeURIComponent(id) + '?learner=' + owner);

  async function restore(id, token) {
    const session = await detail(id);
    if (token !== selection) return;
    if (session.available && !findItem(session.source.id)) await refreshLibrary();
    if (token !== selection || session.learner !== owner) return;
    history.reconcile(session);
    showSession(session);
    return session;
  }

  const dateLabel = ms => new Date(ms).toLocaleString('zh-CN', {
    month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });

  async function navigate(sessionId) {
    const token = ++selection;
    const known = current?.sessionId === sessionId ? current : history.get(sessionId);
    if (known) {
      if (current !== known) showSession(known);
      revealPractice();
      return;
    }
    try {
      if (await restore(sessionId, token)) revealPractice();
    } catch (error) {
      if (token === selection) status(error.message, true);
    }
  }

  function write(message, path, data, done) {
    void task(message, async () => {
      selection++;
      try {
        const session = await post(path, data);
        await accept(session);
      } catch (error) {
        if (data.sessionId && (error.status === 409 || error.status === 410)) {
          history.invalidate();
          await restore(data.sessionId, ++selection);
          await refreshQueue();
        }
        throw error;
      }
    }, done, 'practice');
  }
  function startAssessment(sessionId, point) {
    const data = { learner: owner, sessionId, skill: point.id };
    if (point.custom) Object.assign(data, aiOptions());
    write('正在准备新题…', '/api/retests', data, '新题已保存，答完三项后一起提交。');
  }

  function queueAction(point) {
    const pending = point.tasks[0];
    if (point.activeId) return primary('继续未完成的题组', () => navigate(point.activeId));
    if (!pending?.ready) return null;
    return primary(pending.kind === 'retry' ? '换一组重练' : '开始次日复习', () => startAssessment(pending.sessionId, point));
  }

  function renderPoint(point) {
    const { mastery, tasks: [pending], activeId, diagnosis } = point;
    const area = el('article');
    area.dataset.skill = point.id;
    area.tabIndex = -1;
    area.setAttribute('aria-label', point.title);
    const level = el('span', levels[mastery.level]);
    level.className = 'tag ' + mastery.level;
    if (point.id === review.skills[0].id) level.id = 'mastery';
    const row = el('div');
    row.className = 'bar';
    row.append(el('strong', point.title), level);
    area.append(row);
    if (mastery.evidenceId) {
      const evidence = button(dateLabel(mastery.submittedAt) + ' · 首次 ' + mastery.score + '/3　查看依据',
        () => navigate(mastery.evidenceId));
      evidence.className = 'link evidence';
      area.append(evidence);
    }
    let message;
    if (activeId) message = '有一套新题未提交，完成后更新掌握状态。';
    else if (pending && !pending.available) message = '原课件已失效。请从另一份课件开始新练习。';
    else if (pending?.kind === 'retry') message = '当轮重练 · 请独立尝试一组新输入。';
    else if (pending) message = pending.ready ? '次日复习已到期，试试新的例子。' : dateLabel(pending.dueAt) + ' 开放次日复习';
    else if (diagnosis?.available && !diagnosis.childId) message = diagnosis.stage === 'done' ? '诊断已完成，可换例复测。' : '诊断尚未完成。';
    else if (mastery.level === 'verified') message = '隔日新题已通过，当前没有待办。';
    else message = diagnosis ? '原资料已失效，历史作答已保留。' : '从课件开始诊断，再用新题检查掌握程度。';
    area.append(hint(message));
    const action = queueAction(point);
    if (action) area.append(action);
    if (diagnosis) {
      const label = !diagnosis.available || diagnosis.stage === 'done' ? '查看诊断' : '继续诊断';
      const link = button(label, () => navigate(diagnosis.sessionId));
      link.className = 'link';
      area.append(link);
      if (!action && !pending?.available && diagnosis.available && !diagnosis.childId && diagnosis.stage === 'done') {
        area.append(primary('开始换例复测', () => startAssessment(diagnosis.sessionId, point)));
      }
    }
    if (!diagnosis?.available) {
      const choose = button(point.custom ? '从其他资料重新诊断' : '选择课件开始', () => {
        if (point.custom) {
          $('topic-existing').value = point.id;
          $('topic-existing').onchange();
          $('materials').scrollIntoView({ block: 'start' });
          status('请预览新资料，选定原页或视频位置，再点「再次诊断」。');
          return;
        }
        preferred = point.id;
        $('materials').scrollIntoView({ block: 'start' });
        $('sample').focus({ preventScroll: true });
        status('已选「' + point.title + '」，请点击课件的排序练习或试用示例。');
      });
      choose.className = 'link';
      area.append(choose);
    }
    return area;
  }

  function syncTopics() {
    history.setTopics(review.skills);
    const picker = $('topic-existing'), selected = picker.value;
    const custom = review.skills.filter(s => s.custom);
    if (picker.options.length !== custom.length + 1 || custom.some((s, i) => s.id !== picker.options[i + 1].value)) {
      picker.replaceChildren(new Option('新建知识点', ''), ...custom.map(s => new Option(s.title, s.id)));
      picker.value = custom.some(s => s.id === selected) ? selected : '';
      picker.onchange();
    }
  }

  function renderQueue() {
    queueAvailable = true;
    syncTopics();
    $('review-state').replaceChildren(...review.skills.map(renderPoint));
    const next = $('next-step');
    if (next) renderNext(next, current);
    clearTimeout(refreshTimer);
    const times = review.skills.flatMap(s => s.tasks).filter(t => t.available && !t.ready).map(t => t.dueAt);
    if (times.length) {
      refreshTimer = setTimeout(refreshQueue, Math.min(2147483647, Math.min(...times) - review.now + 100));
    }
  }

  async function refreshQueue() {
    if (!review) return;
    const token = ++revision;
    try {
      const latest = await request('/api/reviews?learner=' + owner);
      if (token !== revision) return;
      review = latest;
      renderQueue();
    } catch {
      if (token !== revision) return;
      queueAvailable = false;
      $('next-step')?.replaceChildren();
      $('review-state').replaceChildren(hint('复习队列暂不可用，请刷新重试。'));
    }
  }
  $('refresh-reviews').onclick = refreshQueue;
  function changed(a, b) {
    return a.learner !== b.learner || a.sessionId !== b.sessionId || a.stage !== b.stage ||
      a.attempts.length !== b.attempts.length || a.available !== b.available;
  }
  function warnChanged() {
    const note = hint('其他窗口已更新本轮练习或资料，已载入最新记录。');
    note.setAttribute('role', 'status');
    panel.prepend(note);
  }
  async function resume() {
    if (isBusy()) return;
    history.invalidate();
    void refreshQueue();
    if (!current) return;
    const token = ++verification, snapshot = current;
    try {
      const latest = await detail(snapshot.sessionId);
      if (token !== verification || current !== snapshot || latest.learner !== owner || isBusy()) return;
      history.reconcile(latest);
      if (changed(current, latest)) {
        showSession(latest);
        warnChanged();
      } else {
        current = latest;
        const next = $('next-step');
        if (next) renderNext(next, current);
      }
    } catch {
      if (token === verification && current === snapshot) status('暂时无法核对练习进度，已保留本页选择。', true);
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void resume();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) void resume(); });

  function renderNext(target, session) {
    target.replaceChildren();
    if (!session?.available || !review || !queueAvailable) return;
    const child = session.child;
    const point = topic(session.skill);
    if (!point) return;
    const pending = point.tasks[0];
    if (child) {
      target.append(button(child.stage === 'done' ? '查看后续成绩' : '继续这组新题', () => navigate(child.sessionId)));
    } else if (point.activeId || pending?.available) {
      const action = queueAction(point);
      if (action) target.append(action);
      else target.append(hint('下一次复习将于 ' + dateLabel(pending.dueAt) + ' 开放。'));
    } else if (session.kind === 'sort' || session.kind === 'diagnosis') {
      target.append(primary('开始换例复测 →', () => startAssessment(session.sessionId, point)),
        hint(point.custom ? '使用原课证据生成三道新题，首次全对后安排次日复习。' : '两组推演和一个理由，首次全对才进入次日复习。'));
    }
  }

  async function configure(item, confirmed, skill = preferred) {
    const point = topic(skill)?.custom ? review.skills[0] : topic(skill) ?? review?.skills[0];
    if (!point) return status('请先重新读取作答记录。', true);
    preferred = point.id;
    const token = ++selection;
    if (!confirmed) {
      try {
        const result = await request('/api/practice?learner=' + owner + '&view=bindings&source=' + encodeURIComponent(item.id) + '&skill=' + encodeURIComponent(point.id));
        confirmed = result.pages;
      } catch {
        if (token === selection) status('暂时无法读取历史页码，请手动核对。', true);
      }
      if (token !== selection) return;
    }
    current = null;
    selection++;
    closeStudy();
    history.select(null);
    showPanel('选择知识点', '核对出处');
    const choose = el('select'), label = el('label', '诊断内容');
    label.className = 'topic-picker';
    choose.id = 'practice-skill';
    choose.append(...review.skills.filter(s => !s.custom).map(s => new Option(s.title, s.id)));
    choose.value = point.id;
    choose.onchange = () => {
      choose.disabled = true;
      panel.querySelector('form').inert = true;
      void configure(item, null, choose.value);
    };
    label.append(choose);
    panel.append(label);
    const form = el('form'), fields = el('div');
    fields.className = 'bindings';
    const bindings = confirmed ?? item.skillPages?.[point.id] ?? item.suggestedPages ?? {};
    const note = confirmed ? '已沿用本档案在这份资料中核对的页码。可预览或重新调整。'
      : bindings.definition && bindings.exchange ? '已从页面文字找到候选页。请预览核对，必要时调整页码。'
      : '未找到完整的讲解。请对照原件手动填写页码。如果资料没有这些内容，请换一份课件。';
    panel.append(el('p', item.name + ' · 共 ' + item.pages + ' 页'), hint(note));
    for (const [key, title] of [['definition', point.pageLabels[0]], ['exchange', point.pageLabels[1]]]) {
      const box = el('div'), label = el('label', title), input = el('input');
      Object.assign(input, { type: 'number', name: key, required: true, min: 1, max: item.pages,
        value: bindings[key] ?? '', placeholder: '页码' });
      label.append(input);
      const preview = button('预览', () => {
        if (input.value && !input.reportValidity()) return;
        start(item, { page: input.valueAsNumber || 1, title: '核对' + title });
        const apply = button('用当前页作为' + title, () => {
          input.value = currentPage();
          closeStudy();
          apply.remove();
          revealPractice();
        });
        apply.id = 'use-page';
        $('pdf-tools').append(apply);
      });
      preview.setAttribute('aria-label', '预览' + title);
      box.append(label, preview);
      fields.append(box);
    }
    form.append(fields, primary('确认页码，开始练习'));
    form.onsubmit = event => {
      event.preventDefault();
      const data = { id: item.id, learner: owner, skill: point.id, definition: form.elements.definition.valueAsNumber,
        exchange: form.elements.exchange.valueAsNumber };
      write('正在建立练习…', '/api/practice', data, '已保存题目和回看出处。');
    };
    panel.append(form);
    revealPractice();
  }

  function answerForm(session, correction = false) {
    const form = el('form'), followup = session.stage === 'followup';
    form.dataset.sessionId = session.sessionId;
    const assessment = session.kind === 'assessment';
    const questions = correction ? session.attempts[0].questions : session.questions;
    if (followup) panel.append(el('p', '首题答错了。请再判断下面两步，看看先回看哪里。'));
    if (assessment) panel.append(hint(correction ? '请改选后提交。订正单独记录，不改变首次成绩和复习安排。'
      : session.custom ? '独立完成三道新题，提交后可查看解析。'
        : '独立完成两组推演，再选择理由。提交后才显示答案与交换步骤。'));
    const groups = questions.map((question, index) => {
      const field = el('fieldset');
      field.append(el('legend', (assessment ? (index + 1) + '. ' : '') + question.prompt));
      const choices = question.options.map((text, i) => {
        const label = el('label'), input = el('input');
        Object.assign(input, { type: 'radio', name: 'q' + index, value: String(i), required: true });
        if (correction) input.checked = session.attempts[0].answers[index] === i;
        label.append(input, ' ', text);
        field.append(label);
        return input;
      });
      form.append(field);
      return choices;
    });
    function send(answers) {
      const data = { learner: owner, sessionId: session.sessionId, stage: correction ? 'correction' : session.stage, answers };
      write('正在判题并保存…', '/api/attempts', data, '作答已保存到本机。');
    }
    form.append(primary(correction ? '提交订正' : followup ? '提交追问，查看建议' : assessment ? '提交三项判断' : '提交答案'));
    if (correction) form.append(button('取消', () => showSession(session)));
    if (followup) form.append(button('跳过追问', () => send([])));
    form.onsubmit = event => {
      event.preventDefault();
      send(groups.map(inputs => inputs.findIndex(input => input.checked)));
    };
    panel.append(form);
  }

  function transcript(session) {
    if (!session.attempts.length) return;
    const details = el('details');
    details.className = 'transcript';
    details.open = session.kind === 'quiz';
    details.append(el('summary', '查看题目与作答 · ' + session.attempts.length + ' 次提交'));
    for (const attempt of session.attempts) {
      details.append(hint(grades[attempt.stage] + ' · ' + time(attempt.submittedAt)));
      for (const [i, question] of attempt.questions.entries()) {
        const selected = attempt.answers[i], correct = attempt.correct[i];
        const result = correct === true ? '正确' : correct === false ? '错误' : '未判定';
        const value = selected == null ? '已跳过' : question.options[selected];
        details.append(el('strong', question.prompt), el('p', '你的选择：' + value + ' · ' + result));
        if (question.answer != null) {
          details.append(hint('正确答案：' + question.options[question.answer] + '　' + question.explanation));
        }
      }
    }
    panel.append(details);
  }

  function showResult(session, item) {
    const { recommendation, pages } = session;
    if (session.kind === 'quiz') {
      const score = session.attempts[0].correct.filter(Boolean).length;
      panel.append(el('h3', '答对 ' + score + ' / 3 题'));
      return;
    }
    if (session.kind === 'assessment') {
      const [first, correction] = session.attempts;
      const score = '首次 ' + first.outcome.score + '/3' + (correction ? '　订正 ' + correction.correct.filter(Boolean).length + '/3' : '');
      panel.append(el('h3', score + '　' + recommendation.title), el('p', recommendation.reason));
      const feedback = el('div');
      feedback.className = 'feedback';
      first.questions.forEach((q, i) => {
        const row = el('div');
        row.className = first.correct[i] ? 'pass' : 'miss';
        const change = correction ? ' · 订正' + (correction.correct[i] ? '正确' : '错误') : '';
        const label = session.custom ? '第 ' + (i + 1) + ' 题' : ['第一组', '第二组', '理由'][i];
        row.append(el('strong', label + (first.correct[i] ? '正确' : '需核对') + change), hint(q.explanation));
        feedback.append(row);
      });
      panel.append(feedback);
      if (correction) panel.append(hint('订正已保存。掌握状态按首次独立作答更新。'));
    } else {
      panel.append(el('h3', recommendation?.title ?? '首题回答正确'),
        el('p', recommendation?.reason ?? session.success));
    }
    if (!item) return;
    const recommended = recommendation?.pages ?? [];
    function titleFor(page) {
      const labels = topic(session.skill).pageLabels;
      return page === pages.definition && page === pages.exchange ? labels.join('与') :
        page === pages.definition ? labels[0] : labels[1];
    }
    function open(page, reveal) {
      start(item, { page, title: '原课回看 · ' + titleFor(page) }, reveal);
    }
    const actions = el('div');
    actions.className = 'actions';
    if (session.custom) {
      const { page, time } = session.source;
      const where = page ? '第 ' + page + ' 页' : clock(time);
      const revisit = reveal => start(item, { page, start: time, title: '回看出题位置 · ' + where }, reveal);
      actions.append(primary('回看出题位置 · ' + where, () => revisit(true)));
      if (recommendation?.revisit || session.attempts[0].outcome?.level === 'needs_work') revisit(false);
    }
    for (const page of session.custom ? [] : new Set([...recommended, pages.definition, pages.exchange])) {
      const index = recommended.indexOf(page);
      const prefix = index === 0 ? '先看' : index > 0 ? '再看' : '自选';
      const link = button(prefix + ' · ' + titleFor(page) + ' · 第 ' + page + ' 页', () => open(page, true));
      if (index === 0) link.className = 'primary';
      actions.append(link);
    }
    if (session.kind === 'assessment' && session.attempts[0].outcome.score < 3 && session.attempts.length === 1) {
      const correct = button('订正这组题', () => {
        closeStudy();
        showPanel(session.title + ' · 订正', '保留首次成绩');
        answerForm(session, true);
        revealPractice();
      });
      correct.id = 'correct';
      actions.append(correct);
    }
    if (session.custom) {
      actions.append(button('再次诊断', () => {
        $('topic-existing').value = session.skill;
        $('topic-existing').onchange();
        start(item, { page: session.source.page, start: session.source.time });
        $('create-topic').scrollIntoView({ block: 'center' });
      }));
    } else if (session.kind === 'sort' || session.attempts[0].outcome.level === 'verified') {
      actions.append(button('新一轮练习', () => configure(item, session.pages, session.skill)));
    }
    const next = el('div');
    next.id = 'next-step';
    next.dataset.id = session.sessionId;
    renderNext(next, session);
    panel.append(actions, next);
    if (!session.custom && recommended.length) open(recommended[0], false);
  }

  function showSession(session) {
    const keepSource = session?.available && current?.learner === session.learner &&
      session.stage === 'done' && reading(session.source.id);
    current = session;
    selection++;
    if (!keepSource) closeStudy();
    history.select(session?.sessionId);
    if (!session) {
      showPanel('定向练习', '离线可用');
      panel.append(el('h3', '同一道错题，先回看哪一步？'),
        el('p', '导入排序课件，答错后用一次追问找到原课中的关键页。再用两组新输入检验自己，首次全对后次日复习。'),
        primary('导入示例并练习', () => $('sample').click()));
      return;
    }
    const item = session.available && findItem(session.source.id);
    if (session.available && !item) {
      showPanel(session.title, '资料待同步');
      panel.append(hint('本轮已保存，暂时无法同步资料库。'),
        button('重新读取资料', () => task('正在同步资料…',
          () => restore(session.sessionId, ++selection), '资料已同步。')));
      return;
    }
    showPanel(session.title, item ? stages[session.stage] : '出处失效');
    const point = topic(session.skill);
    panel.append(hint([session.source.name, point?.title, picker.selectedOptions[0].textContent].filter(Boolean).join(' · ')));
    if (!item) panel.append(el('p', '原资料已删除或失效。保留本轮作答，无法继续练习或回看原件。'));
    if (item && session.kind === 'quiz') {
      const { page, time } = session.source;
      const at = page ? '第 ' + page + ' 页' : clock(time);
      panel.append(button('回看出题位置 · ' + at, () => start(item, { page, start: time })));
    }
    if (session.stage === 'done') showResult(session, item);
    else if (item) answerForm(session);
    transcript(session);
  }

  async function accept(session) {
    if (session.learner !== owner) return;
    if (session.available && !findItem(session.source.id)) {
      history.invalidate();
      try { await refreshLibrary(); }
      catch { /* showSession offers a read-only retry for this saved result. */ }
    }
    const token = session.kind === 'assessment' ? ++revision : revision;
    if (session.kind === 'assessment') {
      queueAvailable = false;
      clearTimeout(refreshTimer);
      $('review-state').replaceChildren(hint('正在更新复习队列…'));
    }
    showSession(session);
    revealPractice();
    const queue = await history.merge(session);
    if (token !== revision) return;
    if (queue) {
      revision++;
      review = queue;
      renderQueue();
    } else if (session.skill) {
      void refreshQueue();
    }
  }
  async function load(learner = owner) {
    const token = ++selection;
    let data;
    try {
      data = await history.initial(learner);
    } catch (error) {
      if (token === selection && !review) {
        history.reset(owner, { sessions: [] });
        history.invalidate();
        $('history-message').replaceChildren(hint('无法读取作答记录。'),
          button('重新读取', () => task('正在读取记录…', () => load(owner), '作答记录已恢复。')));
      }
      throw error;
    }
    if (data.sessions.some(s => s.available && !findItem(s.source.id))) await refreshLibrary();
    if (token !== selection) return;
    revision++;
    if (learner !== owner) {
      preferred = null;
      $('topic-title').value = '';
      $('topic-existing').value = '';
      $('topic-existing').onchange();
    }
    owner = learner;
    picker.value = owner;
    review = data.review;
    history.reset(owner, data);
    showSession(data.detail);
    renderQueue();
    if (location.hash === '#reviews') {
      const card = Array.from($('review-state').children).find(el => el.dataset.skill === preferred);
      card?.focus({ preventScroll: true });
      (card ?? $('reviews')).scrollIntoView({ block: 'start' });
      window.history.replaceState(null, '', location.pathname + location.search);
    }
  }
  picker.onchange = () => void task('正在切换档案…', async () => {
    try { await load(picker.value); }
    finally { picker.value = owner; }
    try { localStorage.setItem('knowflow-learner', owner); } catch {}
  }, '已切换本地作答档案。');
  return { load, configure, accept, learner: () => owner };
}
