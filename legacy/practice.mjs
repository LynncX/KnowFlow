import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { defaultSkill, getSkill, promptKey, skillOf, topics } from './skills.mjs';

function fail(status, message) { throw Object.assign(new Error(message), { status }); }

export function learnerId(value = 'me') {
  if (value !== 'me' && value !== 'peer') fail(400, '请选择有效的本地学习档案。');
  return value;
}

function stageOf(attempts) {
  if (!attempts.length) return 'first';
  return attempts.at(-1).next;
}

function locationOf({ learner, updated, position }, filter) {
  const prefix = filter ? learner + '.' + filter : learner;
  return { position, cursor: `${prefix}.${updated}.${position}` };
}

function readCursor(owner, cursor, filter) {
  const parts = typeof cursor === 'string' && /^(me|peer)(?:\.([a-z0-9-]+))?\.(0|[1-9]\d*)\.([1-9]\d*)$/.exec(cursor);
  if (!parts || parts[1] !== owner || parts[2] !== filter ||
      !Number.isSafeInteger(+parts[3]) || !Number.isSafeInteger(+parts[4])) {
    fail(400, '作答记录游标与档案或知识点不匹配，请重新读取第一页。');
  }
  return [+parts[3], +parts[4]];
}

function verifySkill(spec, supplied) {
  if (supplied !== undefined && supplied !== skillOf(spec)) fail(400, '知识点与原练习不一致。');
}

const modes = { retest: '换例复测', retry: '当轮重练', tomorrow: '次日复习' };

function gradeVariant(correct, spec, submittedAt) {
  const score = correct.filter(Boolean).length;
  if (score < 3) {
    const { reason, pages } = spec.custom
      ? { reason: '请对照原课和错题解析，再用新例题检验理解。', pages: spec.source.page ? [spec.source.page] : [] }
      : getSkill(skillOf(spec)).feedback(correct, spec.pages);
    return {
      outcome: { score, level: 'needs_work', nextKind: 'retry', dueAt: submittedAt },
      recommendation: { title: '待巩固', reason, pages }
    };
  }
  if (spec.mode === 'tomorrow') {
    return {
      outcome: { score, level: 'verified', nextKind: null, dueAt: null },
      recommendation: { title: '隔日通过', reason: '隔日新题三项全对，本次复习已完成。', pages: [] }
    };
  }
  // 本机次日零点开放，跨月、跨年和夏令时均按本地日历计算。
  const midnight = new Date(submittedAt);
  midnight.setHours(24, 0, 0, 0);
  return {
    outcome: { score, level: 'passed', nextKind: 'tomorrow', dueAt: midnight.getTime() },
    recommendation: { title: '初步通过', reason: spec.custom
      ? '三道新题首次作答全部正确。下一次用新题检查隔日表现。'
      : '独立完成两组推演并选对了理由。下一次用新题检查隔日表现。', pages: [] }
  };
}

// Each row holds one immutable question version and at most two submissions.
// A single conditional write stores both the grade and the next action.
export function openPractice(directory, available, now = Date.now) {
  const db = new DatabaseSync(join(directory, 'practice.sqlite'));
  const kind = "json_extract(snapshot, '$.kind')";
  const topic = `coalesce(json_extract(snapshot, '$.skill'), CASE WHEN ${kind} = 'sort' THEN '${defaultSkill}' END)`;
  db.exec(`CREATE TABLE IF NOT EXISTS practice_sessions (
      id TEXT PRIMARY KEY, learner TEXT NOT NULL, snapshot TEXT NOT NULL,
      attempts TEXT NOT NULL DEFAULT '[]', updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS practice_topics (
      id TEXT PRIMARY KEY, learner TEXT NOT NULL, title TEXT NOT NULL COLLATE NOCASE,
      UNIQUE (learner, title)
    );
    CREATE TABLE IF NOT EXISTS practice_prompts (
      learner TEXT NOT NULL, skill TEXT NOT NULL, prompt TEXT NOT NULL,
      PRIMARY KEY (learner, skill, prompt)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS practice_recent ON practice_sessions(learner, updated DESC);
    CREATE INDEX IF NOT EXISTS practice_by_skill ON practice_sessions(learner, json_extract(snapshot, '$.skill'));
    CREATE INDEX IF NOT EXISTS practice_topic_history ON practice_sessions(learner, ${topic}, updated DESC);
    CREATE INDEX IF NOT EXISTS practice_topic_kind ON practice_sessions(learner, ${topic}, ${kind});
    CREATE INDEX IF NOT EXISTS practice_by_parent ON practice_sessions(learner, json_extract(snapshot, '$.parentId'));`);
  const userTopics = db.prepare('SELECT id, title FROM practice_topics WHERE learner = ? ORDER BY rowid');
  const userTopic = db.prepare('SELECT id, title FROM practice_topics WHERE learner = ? AND id = ?');
  const named = db.prepare('SELECT id FROM practice_topics WHERE learner = ? AND title = ?');
  const register = db.prepare('INSERT OR IGNORE INTO practice_topics(id, learner, title) VALUES (?, ?, ?)');
  const remember = db.prepare('INSERT OR IGNORE INTO practice_prompts(learner, skill, prompt) VALUES (?, ?, ?)');
  const insert = db.prepare('INSERT INTO practice_sessions(id, learner, snapshot, updated) VALUES (?, ?, ?, ?)');
  const find = db.prepare('SELECT rowid AS position, * FROM practice_sessions WHERE id = ? AND learner = ?');
  const rows = 'SELECT rowid AS position, * FROM practice_sessions WHERE learner = ?';
  const order = ' ORDER BY updated DESC, rowid DESC';
  const list = db.prepare(rows + order);
  const firstPage = db.prepare(rows + order + ' LIMIT ?');
  const after = db.prepare(rows + ' AND (updated, rowid) < (?, ?)' + order + ' LIMIT ?');
  const scoped = rows + ` AND ${topic} = ?`;
  const scopedFirst = db.prepare(scoped + order + ' LIMIT ?');
  const scopedAfter = db.prepare(scoped + ' AND (updated, rowid) < (?, ?)' + order + ' LIMIT ?');
  const diagnoses = db.prepare(`SELECT id, attempts, json_extract(snapshot, '$.source.id') AS source
    FROM practice_sessions WHERE learner = ? AND ${topic} = ? AND ${kind} = ? ORDER BY rowid DESC`);
  const recentRounds = db.prepare(scoped + order + ' LIMIT 3');
  const lastPages = db.prepare(`SELECT json_extract(snapshot, '$.pages') AS pages FROM practice_sessions
    WHERE learner = ? AND ${topic} = ? AND json_extract(snapshot, '$.source.id') = ? AND json_extract(snapshot, '$.pages') IS NOT NULL`
    + order + ' LIMIT 1');
  const save = db.prepare('UPDATE practice_sessions SET attempts = ?, updated = ? WHERE id = ? AND attempts = ?');
  // 每套新题只对应一个来源。复习队列直接从首次判定恢复，订正和重复请求无需再同步第二份状态。
  const byParent = db.prepare(rows + " AND json_extract(snapshot, '$.parentId') = ? LIMIT 1");
  const assessments = scoped + ` AND ${kind} = 'assessment'`;
  const latest = db.prepare(assessments + ' ORDER BY rowid DESC LIMIT 1');
  const latestGraded = db.prepare(assessments + " AND attempts != '[]' ORDER BY rowid DESC LIMIT 1");

  function resolveTopic(owner, id) {
    if (typeof id !== 'string' || !id.startsWith('custom-')) return getSkill(id);
    const entry = userTopic.get(owner, id);
    if (!entry) fail(400, '当前档案没有这个自定义知识点。');
    return { ...entry, custom: true };
  }

  function availabilityForRead() {
    const checked = new Map();
    return id => {
      if (!checked.has(id)) checked.set(id, available(id));
      return checked.get(id);
    };
  }
  function view(row, check = available) {
    const spec = JSON.parse(row.snapshot), attempts = JSON.parse(row.attempts);
    const stage = stageOf(attempts);
    return {
      sessionId: row.id, learner: row.learner, kind: spec.kind, title: spec.title, version: spec.version,
      mode: spec.mode, parentId: spec.parentId, skill: skillOf(spec), custom: spec.custom,
      success: spec.kind === 'sort' && stage === 'done' && !attempts.at(-1).recommendation
        ? getSkill(skillOf(spec)).success : spec.custom && stage === 'done' ? '请结合解析核对原课，再用新题检验。' : undefined,
      source: spec.source, pages: spec.pages, available: check(spec.source.id), updated: row.updated,
      stage, questions: (spec[stage] ?? []).map(({ prompt, options }) => ({ prompt, options })),
      attempts: attempts.map(attempt => ({
        ...attempt,
        questions: spec[attempt.stage === 'correction' ? 'first' : attempt.stage].map(({ prompt, options, answer, explanation }) =>
          stage === 'followup' ? { prompt, options } : { prompt, options, answer, explanation })
      })),
      recommendation: (spec.kind === 'assessment' ? attempts[0] : attempts.at(-1))?.recommendation ?? null
    };
  }
  // 详情单独查询直接后续，不在历史列表上逐行查找。
  function withChild(row, check = available) {
    const session = view(row, check);
    const child = session.kind !== 'quiz' && session.stage === 'done' && byParent.get(row.learner, row.id);
    return { ...session, ...locationOf(row),
      child: child ? { sessionId: child.id, stage: stageOf(JSON.parse(child.attempts)) } : null };
  }
  function detail(learner, sessionId) {
    const row = find.get(sessionId, learnerId(learner));
    if (!row) fail(404, '当前档案没有这轮练习。');
    return withChild(row);
  }
  function bindings(learner, source, skill) {
    if (!source) fail(400, '请指定资料编号。');
    const row = lastPages.get(learnerId(learner), getSkill(skill).id, source);
    return { pages: row ? JSON.parse(row.pages) : null };
  }
  function summary(learner, { limit = 30, cursor = null, includeDetail = true, skill } = {}) {
    const owner = learnerId(learner);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) fail(400, '每页记录数应为 1–50。');
    const args = skill === undefined ? [owner] : [owner, resolveTopic(owner, skill).id];
    const [initial, more] = skill === undefined ? [firstPage, after] : [scopedFirst, scopedAfter];
    const page = cursor === null ? initial.all(...args, limit + 1)
      : more.all(...args, ...readCursor(owner, cursor, skill), limit + 1);
    const check = availabilityForRead();
    const sessions = page.slice(0, limit).map(row => {
      const spec = JSON.parse(row.snapshot), attempts = JSON.parse(row.attempts);
      const { kind, title, source } = spec;
      const recommendation = (kind === 'assessment' ? attempts[0] : attempts.at(-1))?.recommendation;
      return {
        sessionId: row.id, kind, title, skill: skillOf(spec), source: { id: source.id, name: source.name }, ...locationOf(row, skill),
        updated: row.updated, available: check(source.id), stage: stageOf(attempts), attemptCount: attempts.length,
        score: attempts[0]?.outcome?.score ?? null, recommendationTitle: recommendation?.title ?? null
      };
    });
    const result = { sessions, nextCursor: page.length > limit ? sessions.at(-1).cursor : null };
    if (cursor === null) {
      result.review = reviews(owner, undefined, check);
      if (includeDetail) result.detail = page.length ? withChild(page[0], check) : null;
    }
    return result;
  }
  function create(learner, spec) {
    const id = randomUUID();
    const owner = learnerId(learner);
    // Custom sessions and all their prompt keys are committed together, including concurrent retries.
    if (spec.custom) {
      for (const { prompt } of [...spec.first, ...(spec.followup ?? [])]) {
        if (!remember.run(owner, spec.skill, promptKey(prompt)).changes) fail(422, '该知识点已用过这道题，请重新出题。');
      }
    }
    insert.run(id, owner, JSON.stringify(spec), now());
    return detail(learner, id);
  }
  function startSort(item, { learner, definition, exchange, skill }) {
    const entry = getSkill(skill);
    if (item.kind !== 'pdf' || ![definition, exchange].every(p => Number.isInteger(p) && p >= 1 && p <= item.pages.length)) {
      fail(400, '请先核对并填写这份 PDF 中的两处讲解页码。');
    }
    if (!available(item.id)) fail(410, '资料已失效，请重新导入。');
    return create(learner, { ...entry.lesson, skill: entry.id, source: { id: item.id, name: item.name, kind: item.kind }, pages: { definition, exchange } });
  }
  function startQuiz(item, { learner, page, time }, questions) {
    const position = item.kind === 'pdf' ? { page } : { time: Math.min(time, item.duration) };
    return create(learner, { kind: 'quiz', version: 'quiz-v1', title: 'AI 随堂检测', first: questions,
      source: { id: item.id, name: item.name, kind: item.kind, ...position } });
  }

  function prepareTopic(item, { learner, title, skill, page, time }) {
    const owner = learnerId(learner);
    const source = { id: item.id, name: item.name, kind: item.kind };
    if (item.kind === 'pdf') {
      if (!Number.isInteger(page) || page < 1 || page > item.pages.length) fail(400, '请指定有效页码。');
      source.page = page;
    } else {
      if (!Number.isFinite(time) || time < 0 || time > item.duration) fail(400, '请指定有效的视频位置。');
      source.time = time;
    }
    if (!available(item.id)) fail(410, '原件已失效，请重新导入。');
    const draft = { owner, source, mode: 'diagnosis', previous: [] };
    if (skill !== undefined) {
      const entry = resolveTopic(owner, skill);
      if (!entry.custom) fail(400, '请选择自定义知识点。');
      return { ...draft, skill, title: entry.title, previous: recentPrompts(owner, skill) };
    }
    const name = typeof title === 'string' ? title.normalize('NFKC').trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > 80) fail(400, '知识点名称应为 1–80 个字符。');
    if (topics.some(t => t.title === name) || named.get(owner, name)) fail(409, '该知识点已存在，请选择已有知识点。');
    return { ...draft, title: name };
  }

  // Bound model input to three rounds. The local unique index covers all earlier rounds.
  function recentPrompts(owner, skill) {
    return recentRounds.all(owner, skill).flatMap(row => {
      const spec = JSON.parse(row.snapshot);
      return [...spec.first, ...(spec.followup ?? [])].map(q => q.prompt);
    });
  }

  function saveTopic({ owner, source, title, skill }, questions) {
    return transaction(() => {
      if (!available(source.id)) fail(410, '资料在出题期间失效，请重新选择。');
      const id = skill ?? 'custom-' + randomUUID();
      if (!skill && !register.run(id, owner, title).changes) fail(409, '知识点已创建，请从队列中继续。');
      return create(owner, { kind: 'diagnosis', custom: true, skill: id, title, version: 'custom-v1',
        source, first: questions.slice(0, 1), followup: questions.slice(1) });
    });
  }

  function reviews(learner, selected, check = availabilityForRead()) {
    const owner = learnerId(learner), clock = now();
    if (selected !== undefined) return progress(owner, resolveTopic(owner, selected), clock, check);
    const entries = [...topics, ...userTopics.all(owner).map(t => ({ ...t, custom: true }))];
    const skills = entries.map(entry => progress(owner, entry, clock, check));
    // Older clients read the original point at the top level.
    const { mastery, activeId, tasks } = skills.find(s => s.id === defaultSkill);
    return { now: clock, mastery, activeId, tasks, skills };
  }

  function progress(owner, entry, clock, check) {
    const { id: skill, title, pageLabels, custom } = entry;
    let diagnosis = null;
    for (const row of diagnoses.iterate(owner, skill, custom ? 'diagnosis' : 'sort')) {
      const valid = check(row.source);
      if (diagnosis && !valid) continue;
      const childId = byParent.get(owner, row.id)?.id ?? null;
      if (diagnosis && childId) continue;
      diagnosis = { sessionId: row.id, stage: stageOf(JSON.parse(row.attempts)), available: valid, childId };
      if (valid && !childId) break;
    }
    const recent = latest.get(owner, skill);
    const graded = recent?.attempts === '[]' ? latestGraded.get(owner, skill) : recent;
    const open = recent?.attempts === '[]' && check(JSON.parse(recent.snapshot).source.id);
    const state = {
      id: skill, title, pageLabels, custom, diagnosis, now: clock, activeId: open ? recent.id : null, tasks: [],
      mastery: { level: 'unassessed', evidenceId: null }
    };
    if (!graded) return state;
    const { outcome, submittedAt } = JSON.parse(graded.attempts)[0];
    const { source, mode } = JSON.parse(graded.snapshot);
    state.mastery = { level: outcome.level, evidenceId: graded.id, submittedAt, score: outcome.score, mode };
    if (outcome.nextKind) {
      const valid = check(source.id);
      state.tasks.push({
        skill, kind: outcome.nextKind, sessionId: graded.id, dueAt: outcome.dueAt, source,
        available: valid, ready: valid && clock >= outcome.dueAt
      });
    }
    return state;
  }

  function startRetest({ learner, sessionId, skill: requested }, generated) {
    const owner = learnerId(learner);
    if (typeof sessionId !== 'string') fail(400, '缺少来源练习编号。');
    const row = find.get(sessionId, owner);
    if (!row) fail(404, '当前档案没有这轮练习。');
    const parent = view(row);
    verifySkill(parent, requested);
    const skill = parent.skill;
    if (!parent.available) fail(410, '原资料已失效，请重新选择课件。');
    if (parent.kind === 'quiz' || parent.stage !== 'done') fail(409, '请先完成诊断或当前练习。');
    const existing = byParent.get(owner, sessionId);
    if (existing) return withChild(existing);
    const entry = resolveTopic(owner, skill);
    const { tasks: [task], activeId } = progress(owner, entry, now(), availabilityForRead());
    if (activeId) fail(409, '还有一套新题未提交，请从复习队列继续。');
    let mode = 'retest';
    if (parent.kind === 'assessment') {
      if (task?.sessionId !== sessionId || !task.ready) fail(409, '复习尚未到期或已经完成。');
      mode = task.kind;
    } else if (task?.available) {
      fail(409, '这个知识点已有任务，请从复习队列继续。');
    }
    const previous = latest.get(owner, skill);
    const index = previous ? JSON.parse(previous.snapshot).index + 1 : 0;
    if (entry.custom && !generated) {
      return { generate: { title: entry.title, source: parent.source, mode, previous: recentPrompts(owner, skill) } };
    }
    return create(owner, { kind: 'assessment', version: entry.custom ? 'custom-variant-v1' : entry.variantVersion,
      custom: entry.custom, skill, mode,
      parentId: sessionId, title: modes[mode], source: parent.source, pages: parent.pages,
      index, first: entry.custom ? generated : entry.variant(index) });
  }

  // 选取题组和占用当前任务一起完成，两个窗口同时打开也只生成一套。
  function retest(data, generated) {
    return transaction(() => startRetest(data, generated));
  }

  function transaction(work, begin = 'BEGIN IMMEDIATE') {
    db.exec(begin);
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function submit({ learner, sessionId, stage, answers, skill }) {
    if (typeof sessionId !== 'string' || !Array.isArray(answers)) fail(400, '缺少练习编号或答案。');
    const owner = learnerId(learner), row = find.get(sessionId, owner);
    if (!row) fail(404, '当前档案没有这轮练习。');
    const spec = JSON.parse(row.snapshot), attempts = JSON.parse(row.attempts);
    verifySkill(spec, skill);
    const previous = attempts.find(a => a.stage === stage);
    if (previous) {
      if (JSON.stringify(previous.answers) === JSON.stringify(answers)) return withChild(row);
      fail(409, '本题已提交。请查看原记录，或重新开始一轮练习。');
    }
    if (!available(spec.source.id)) fail(410, '原资料已删除或失效，无法继续本轮练习。');
    const correction = stage === 'correction' && spec.kind === 'assessment' && attempts[0]?.outcome?.score < 3;
    if (!correction && (stage === 'done' || stage !== stageOf(attempts))) fail(409, '练习进度已变化，请重新打开记录。');
    const questions = spec[correction ? 'first' : stage], skip = stage === 'followup' && answers.length === 0;
    if (!skip && (answers.length !== questions.length ||
        answers.some((a, i) => !Number.isInteger(a) || a < 0 || a >= questions[i].options.length))) {
      fail(400, '请为每道题选择有效答案。');
    }
    if (correction && answers.every((answer, i) => answer === attempts[0].answers[i])) {
      fail(400, '请先改选至少一项，再提交订正。');
    }
    const correct = answers.map((a, i) => spec.kind === 'sort' && stage === 'followup' && a === 2 ? null : a === questions[i].answer);
    const next = spec.followup && stage === 'first' && !correct[0] ? 'followup' : 'done';
    const submittedAt = now();
    const result = spec.kind === 'assessment' && !correction ? gradeVariant(correct, spec, submittedAt)
      : { recommendation: null };
    if (stage === 'followup') {
      const needsReview = !correct.length || !correct.every(Boolean);
      result.recommendation = spec.custom ? {
        title: needsReview ? '回看出题位置' : '两项追问均正确',
        reason: needsReview ? '请对照原课和本轮解析，核对尚未确定的判断。' : '可以用新例题验证理解。',
        pages: needsReview && spec.source.page ? [spec.source.page] : [], revisit: needsReview
      } : getSkill(skillOf(spec)).advice(answers, spec.pages);
    }
    attempts.push({ stage, answers, correct, submittedAt, next, ...result });
    const updated = JSON.stringify(attempts);
    if (!save.run(updated, submittedAt, sessionId, row.attempts).changes) fail(409, '记录已更新，请刷新后重试。');
    return withChild({ ...row, attempts: updated, updated: submittedAt });
  }
  function history(learner, check = availabilityForRead()) {
    const children = new Map();
    const sessions = list.all(learnerId(learner)).map(row => {
      const session = view(row, check);
      if (session.parentId) children.set(session.parentId, { sessionId: session.sessionId, stage: session.stage });
      return { ...session, ...locationOf(row) };
    });
    for (const session of sessions) session.child = children.get(session.sessionId) ?? null;
    return sessions;
  }
  function overview(learner) {
    const check = availabilityForRead();
    return { sessions: history(learner, check), review: reviews(learner, undefined, check) };
  }
  // All statements for one response see a single snapshot without taking a write lock.
  const read = fn => (...args) => transaction(() => fn(...args), 'BEGIN');
  return { startSort, startQuiz, prepareTopic, saveTopic, submit, retest, history, bindings,
    reviews: read(reviews), overview: read(overview), summary: read(summary), detail: read(detail),
    close: () => db.close() };
}
