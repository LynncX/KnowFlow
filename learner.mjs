// Learner State machine, prerequisite graph, FSRS review queue,
// and deterministic adaptive study planner for KnowFlow.
// Shares the same SQLite database connection as KnowFlowStore.
import { randomUUID } from 'node:crypto';
import { RATING, evaluateMemory, scheduleReview } from './fsrs.mjs';
import { extractConceptCandidates, normalizeConceptKey } from './text.mjs';

const LEARNER_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS concept_prerequisites (
  concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  prereq_concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  weight REAL NOT NULL DEFAULT 1.0,
  source TEXT NOT NULL DEFAULT 'EXTRACTED',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (concept_id, prereq_concept_id)
);

CREATE INDEX IF NOT EXISTS idx_prereq_reverse ON concept_prerequisites(prereq_concept_id);

CREATE TABLE IF NOT EXISTS learning_events (
  id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL DEFAULT 'default',
  event_type TEXT NOT NULL,
  material_id TEXT,
  chunk_id TEXT,
  concept_id TEXT,
  rating INTEGER,
  correct INTEGER,
  used_hint INTEGER NOT NULL DEFAULT 0,
  misconception TEXT NOT NULL DEFAULT '',
  locator_json TEXT NOT NULL DEFAULT '{}',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_learner_time ON learning_events(learner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_learner_concept ON learning_events(learner_id, concept_id);

CREATE TABLE IF NOT EXISTS learner_concept_state (
  learner_id TEXT NOT NULL DEFAULT 'default',
  concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'unknown',
  mastery_score REAL NOT NULL DEFAULT 0,
  stability REAL NOT NULL DEFAULT 0,
  difficulty REAL NOT NULL DEFAULT 5.0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  independent_correct INTEGER NOT NULL DEFAULT 0,
  assisted_correct INTEGER NOT NULL DEFAULT 0,
  wrong_count INTEGER NOT NULL DEFAULT 0,
  view_count INTEGER NOT NULL DEFAULT 0,
  skip_count INTEGER NOT NULL DEFAULT 0,
  last_evidence TEXT NOT NULL DEFAULT '',
  last_misconception TEXT NOT NULL DEFAULT '',
  user_note TEXT NOT NULL DEFAULT '',
  exclude_from_rec INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER,
  last_reviewed_at INTEGER,
  next_review_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (learner_id, concept_id)
);

CREATE INDEX IF NOT EXISTS idx_state_learner_due ON learner_concept_state(learner_id, next_review_at);

CREATE TABLE IF NOT EXISTS review_cards (
  id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL DEFAULT 'default',
  concept_id TEXT REFERENCES concepts(id) ON DELETE SET NULL,
  material_id TEXT,
  chunk_id TEXT,
  prompt TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  answer INTEGER,
  explanation TEXT NOT NULL DEFAULT '',
  misconception TEXT NOT NULL DEFAULT '',
  locator_json TEXT NOT NULL DEFAULT '{}',
  stability REAL NOT NULL DEFAULT 0,
  difficulty REAL NOT NULL DEFAULT 5.0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  last_reviewed_at INTEGER,
  next_review_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cards_learner_due ON review_cards(learner_id, next_review_at);
`;

// Domain prerequisite seeds: [targetConcept, prerequisiteConcept]
const SEED_PREREQUISITES = [
  ['动态规划', '复杂度分析'],
  ['动态规划', '分治法'],
  ['贪心算法', '复杂度分析'],
  ['堆排序', '二叉树'],
  ['最短路径', '贪心算法'],
  ['最小生成树', '贪心算法'],
  ['多头注意力', '自注意力机制'],
  ['反向传播', '梯度下降'],
  ['位置编码', '自注意力机制']
];

const VALID_EVENTS = new Set(['view', 'skip', 'ask', 'hint', 'attempt', 'review', 'override']);
const VALID_STATUSES = new Set(['unknown', 'skipped', 'needs_review', 'learning', 'mastered']);

function computeMasteryScore(state, mem) {
  if (!state) return 0;
  if (state.reps === 0) {
    return state.status === 'skipped' ? 15 : state.view_count > 0 ? 10 : 0;
  }
  const totalAttempts = state.independent_correct + state.assisted_correct + state.wrong_count;
  const accuracy = totalAttempts > 0
    ? (state.independent_correct + 0.65 * state.assisted_correct) / totalAttempts
    : 0;
  const r = mem.retrievability || 0;
  const stabilityBonus = Math.min(1, Math.log1p(state.stability) / Math.log1p(14));
  let raw = 100 * (0.45 * r + 0.35 * accuracy + 0.2 * stabilityBonus);
  if (state.status === 'needs_review') raw = Math.min(raw, 45);
  if (state.independent_correct === 1 && state.assisted_correct === 0 && state.wrong_count === 0) {
    // Single correct answer is preliminary evidence, never jumps straight to 95+.
    raw = Math.min(raw, 72);
  }
  return Math.round(Math.max(5, Math.min(100, raw)));
}

function deriveStatus(prev, rating, scheduled, counters) {
  if (rating === RATING.AGAIN) return 'needs_review';
  if (rating === RATING.HARD) return 'learning';
  // Require at least 2 independent recalls and FSRS stability >= 5 days to reach mastered.
  if (counters.independent_correct >= 2 && scheduled.stability >= 5) {
    return 'mastered';
  }
  return 'learning';
}

function estimateChunkMinutes(chunk) {
  if (chunk.kind === 'video' && Number.isFinite(chunk.start) && Number.isFinite(chunk.end)) {
    return Math.max(1, Math.min(12, Math.ceil((chunk.end - chunk.start) / 60)));
  }
  if (chunk.kind === 'markdown') return 3;
  return 4;
}

export class LearnerEngine {
  constructor(store) {
    this.store = store;
    this.db = store.db;
    this.db.exec(LEARNER_SCHEMA_SQL);
    this.#prepareStatements();
    this.#seedPrerequisites();
  }

  #prepareStatements() {
    const db = this.db;
    this.stmt = {
      upsertPrereq: db.prepare(`
        INSERT INTO concept_prerequisites (concept_id, prereq_concept_id, weight, source, created_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(concept_id, prereq_concept_id) DO UPDATE SET
          weight=MAX(concept_prerequisites.weight, excluded.weight),
          source=CASE WHEN concept_prerequisites.source='EXTRACTED' THEN 'EXTRACTED' ELSE excluded.source END
      `),
      getPrereqs: db.prepare(`
        SELECT cp.prereq_concept_id AS id, c.canonical_name AS name, cp.weight, cp.source
        FROM concept_prerequisites cp
        JOIN concepts c ON c.id = cp.prereq_concept_id
        WHERE cp.concept_id = ?
        ORDER BY cp.weight DESC, c.canonical_name ASC
      `),
      getDependents: db.prepare(`
        SELECT cp.concept_id AS id, c.canonical_name AS name, cp.weight, cp.source
        FROM concept_prerequisites cp
        JOIN concepts c ON c.id = cp.concept_id
        WHERE cp.prereq_concept_id = ?
        ORDER BY cp.weight DESC, c.canonical_name ASC
      `),
      insertEvent: db.prepare(`
        INSERT INTO learning_events
          (id, learner_id, event_type, material_id, chunk_id, concept_id, rating, correct, used_hint, misconception, locator_json, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      listEvents: db.prepare(`
        SELECT * FROM learning_events
        WHERE learner_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `),
      getState: db.prepare(`
        SELECT s.*, c.canonical_name
        FROM learner_concept_state s
        JOIN concepts c ON c.id = s.concept_id
        WHERE s.learner_id = ? AND s.concept_id = ?
      `),
      listStates: db.prepare(`
        SELECT s.*, c.canonical_name
        FROM learner_concept_state s
        JOIN concepts c ON c.id = s.concept_id
        WHERE s.learner_id = ?
        ORDER BY s.updated_at DESC
      `),
      upsertState: db.prepare(`
        INSERT INTO learner_concept_state (
          learner_id, concept_id, status, mastery_score, stability, difficulty, reps, lapses,
          independent_correct, assisted_correct, wrong_count, view_count, skip_count,
          last_evidence, last_misconception, user_note, exclude_from_rec,
          last_seen_at, last_reviewed_at, next_review_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(learner_id, concept_id) DO UPDATE SET
          status=excluded.status,
          mastery_score=excluded.mastery_score,
          stability=excluded.stability,
          difficulty=excluded.difficulty,
          reps=excluded.reps,
          lapses=excluded.lapses,
          independent_correct=excluded.independent_correct,
          assisted_correct=excluded.assisted_correct,
          wrong_count=excluded.wrong_count,
          view_count=excluded.view_count,
          skip_count=excluded.skip_count,
          last_evidence=excluded.last_evidence,
          last_misconception=excluded.last_misconception,
          user_note=excluded.user_note,
          exclude_from_rec=excluded.exclude_from_rec,
          last_seen_at=excluded.last_seen_at,
          last_reviewed_at=excluded.last_reviewed_at,
          next_review_at=excluded.next_review_at,
          updated_at=excluded.updated_at
      `),
      insertCard: db.prepare(`
        INSERT INTO review_cards (
          id, learner_id, concept_id, material_id, chunk_id, prompt, options_json, answer, explanation,
          misconception, locator_json, stability, difficulty, reps, lapses, last_reviewed_at, next_review_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      updateCard: db.prepare(`
        UPDATE review_cards SET
          misconception=?, stability=?, difficulty=?, reps=?, lapses=?,
          last_reviewed_at=?, next_review_at=?, updated_at=?
        WHERE id=?
      `),
      getCard: db.prepare(`
        SELECT rc.*, c.canonical_name, m.name AS material_name, m.kind AS material_kind, m.course AS material_series
        FROM review_cards rc
        LEFT JOIN concepts c ON c.id = rc.concept_id
        LEFT JOIN materials m ON m.id = rc.material_id
        WHERE rc.id = ?
      `),
      findCardByPrompt: db.prepare(`
        SELECT * FROM review_cards
        WHERE learner_id = ? AND prompt = ? AND COALESCE(concept_id, '') = COALESCE(?, '')
        LIMIT 1
      `),
      listCards: db.prepare(`
        SELECT rc.*, c.canonical_name, m.name AS material_name, m.kind AS material_kind, m.course AS material_series
        FROM review_cards rc
        LEFT JOIN concepts c ON c.id = rc.concept_id
        LEFT JOIN materials m ON m.id = rc.material_id
        WHERE rc.learner_id = ?
        ORDER BY rc.next_review_at ASC
      `)
    };
  }

  #seedPrerequisites() {
    const now = Date.now();
    this.store.transaction(() => {
      for (const [targetName, prereqName] of SEED_PREREQUISITES) {
        const target = this.resolveConcept(targetName);
        const prereq = this.resolveConcept(prereqName);
        if (target && prereq && target.id !== prereq.id) {
          this.stmt.upsertPrereq.run(target.id, prereq.id, 1.0, 'EXTRACTED', now);
        }
      }
    });
  }

  resolveConcept(idOrName) {
    if (!idOrName || typeof idOrName !== 'string') return null;
    const raw = idOrName.trim();
    if (!raw) return null;
    const byId = this.db.prepare('SELECT * FROM concepts WHERE id = ?').get(raw);
    if (byId) return byId;
    const norm = normalizeConceptKey(raw);
    if (!norm) return null;
    return this.store.stmt.findConceptByAlias.get(norm)
      || this.store.stmt.findConceptByNorm.get(norm)
      || null;
  }

  addPrerequisite({ conceptName, prerequisiteName, weight = 1.0, source = 'EXTRACTED' }) {
    const c = this.store.registerAlias({ canonicalName: conceptName });
    const p = this.store.registerAlias({ canonicalName: prerequisiteName });
    if (c.id === p.id) throw new Error('概念不能将自身设为前置知识。');
    this.stmt.upsertPrereq.run(c.id, p.id, Number(weight) || 1.0, source, Date.now());
    return {
      concept: { id: c.id, canonicalName: c.canonicalName },
      prerequisite: { id: p.id, canonicalName: p.canonicalName },
      weight: Number(weight) || 1.0,
      source
    };
  }

  getPrerequisites(conceptId) {
    return this.stmt.getPrereqs.all(conceptId);
  }

  getDependents(conceptId) {
    return this.stmt.getDependents.all(conceptId);
  }

  #findChunkByLocator({ materialId, chunkId, page, time, section }) {
    if (chunkId) {
      const row = this.store.stmt.getChunk.get(chunkId);
      if (row) return row;
    }
    if (!materialId) return null;
    if (Number.isInteger(page)) {
      return this.db.prepare(`
        SELECT c.*, m.name AS material_name, m.kind AS material_kind, m.course AS material_series
        FROM chunks c JOIN materials m ON m.id = c.material_id
        WHERE c.material_id = ? AND c.page = ? LIMIT 1
      `).get(materialId, page);
    }
    if (section) {
      return this.db.prepare(`
        SELECT c.*, m.name AS material_name, m.kind AS material_kind, m.course AS material_series
        FROM chunks c JOIN materials m ON m.id = c.material_id
        WHERE c.material_id = ? AND c.section_anchor = ? LIMIT 1
      `).get(materialId, section);
    }
    if (Number.isFinite(time)) {
      return this.db.prepare(`
        SELECT c.*, m.name AS material_name, m.kind AS material_kind, m.course AS material_series
        FROM chunks c JOIN materials m ON m.id = c.material_id
        WHERE c.material_id = ? AND c.start_sec <= ? AND c.end_sec >= ?
        ORDER BY c.chunk_index ASC LIMIT 1
      `).get(materialId, time, time);
    }
    return null;
  }

  #resolveConceptsForEvent({ conceptId, conceptName, chunkId, materialId, page, time, section, textHint = '' }) {
    const resolved = new Map();
    if (conceptId || conceptName) {
      const found = this.resolveConcept(conceptId || conceptName);
      if (found) resolved.set(found.id, found);
      else if (conceptName) {
        const created = this.store.registerAlias({ canonicalName: conceptName });
        resolved.set(created.id, { id: created.id, canonical_name: created.canonicalName });
      }
    }
    if (!resolved.size && textHint) {
      for (const cand of extractConceptCandidates(textHint, '')) {
        const found = this.resolveConcept(cand.name);
        if (found) resolved.set(found.id, found);
      }
    }
    const chunk = this.#findChunkByLocator({ materialId, chunkId, page, time, section });
    if (!resolved.size && chunk) {
      for (const c of this.store.stmt.getConceptsForChunk.all(chunk.id)) {
        resolved.set(c.id, { id: c.id, canonical_name: c.canonical_name });
      }
    }
    return { concepts: [...resolved.values()], chunk };
  }

  #bestChunkForConcept(conceptId, allowedMaterialIds = null, series = '', excludeChunkIds = null) {
    const rows = this.store.stmt.getChunksByConcept.all(conceptId);
    const filtered = rows.filter(r => {
      if (allowedMaterialIds && !allowedMaterialIds.has(r.material_id)) return false;
      if (series && r.material_course !== series) return false;
      return true;
    });
    const base = filtered.length ? filtered : rows;
    if (!base.length) return null;
    const unpicked = excludeChunkIds ? base.filter(r => !excludeChunkIds.has(r.id)) : base;
    const list = unpicked.length ? unpicked : base;
    list.sort((a, b) => (b.concept_weight || 1) - (a.concept_weight || 1) || a.chunk_index - b.chunk_index);
    const r = list[0];
    return {
      chunkId: r.id,
      materialId: r.material_id,
      materialName: r.material_name,
      kind: r.material_kind,
      series: r.material_course,
      headingPath: r.heading_path,
      page: r.page,
      start: r.start_sec,
      end: r.end_sec,
      section: r.section_anchor,
      snippet: (r.text || '').replace(/\s+/g, ' ').slice(0, 200),
      locator: r.locator_type === 'pdf_page'
        ? { type: 'pdf_page', page: r.page, label: `第 ${r.page} 页` }
        : r.locator_type === 'video_segment'
          ? { type: 'video_segment', start: r.start_sec, end: r.end_sec, label: `${Math.round(r.start_sec)}–${Math.round(r.end_sec)} 秒` }
          : { type: 'markdown_section', section: r.section_anchor, label: r.heading_path || r.section_anchor }
    };
  }

  #formatStateRow(row, now) {
    if (!row) return null;
    const mem = evaluateMemory({
      stability: row.stability,
      difficulty: row.difficulty,
      reps: row.reps,
      lastReviewedAt: row.last_reviewed_at,
      nextReviewAt: row.next_review_at
    }, now);
    const score = computeMasteryScore(row, mem);
    const effectiveStatus = (row.status === 'mastered' && mem.isDue && mem.retrievability < 0.78)
      ? 'needs_review'
      : row.status;
    return {
      learnerId: row.learner_id,
      conceptId: row.concept_id,
      conceptName: row.canonical_name,
      status: effectiveStatus,
      storedStatus: row.status,
      masteryScore: score,
      fsrs: {
        stability: row.stability,
        difficulty: row.difficulty,
        retrievability: mem.retrievability,
        reps: row.reps,
        lapses: row.lapses,
        isDue: mem.isDue,
        overdueDays: mem.overdueDays,
        lastReviewedAt: row.last_reviewed_at,
        nextReviewAt: row.next_review_at
      },
      counts: {
        independentCorrect: row.independent_correct,
        assistedCorrect: row.assisted_correct,
        wrong: row.wrong_count,
        views: row.view_count,
        skips: row.skip_count
      },
      lastEvidence: row.last_evidence,
      lastMisconception: row.last_misconception,
      userNote: row.user_note,
      excludeFromRecommendation: Boolean(row.exclude_from_rec),
      lastSeenAt: row.last_seen_at,
      updatedAt: row.updated_at
    };
  }

  #getOrEmptyState(learnerId, conceptId) {
    return this.stmt.getState.get(learnerId, conceptId) ?? {
      learner_id: learnerId,
      concept_id: conceptId,
      status: 'unknown',
      mastery_score: 0,
      stability: 0,
      difficulty: 5.0,
      reps: 0,
      lapses: 0,
      independent_correct: 0,
      assisted_correct: 0,
      wrong_count: 0,
      view_count: 0,
      skip_count: 0,
      last_evidence: '',
      last_misconception: '',
      user_note: '',
      exclude_from_rec: 0,
      last_seen_at: null,
      last_reviewed_at: null,
      next_review_at: null,
      updated_at: 0
    };
  }

  recordEvent({
    learnerId = 'default',
    eventType,
    materialId = null,
    chunkId = null,
    conceptId = null,
    conceptName = null,
    page = null,
    time = null,
    section = null,
    rating = null,
    correct = null,
    usedHint = false,
    misconception = '',
    evidence = '',
    card = null,
    payload = {},
    now = Date.now()
  }) {
    if (!VALID_EVENTS.has(eventType)) {
      throw new Error(`不支持的学习事件类型：${eventType}`);
    }
    const { concepts, chunk } = this.#resolveConceptsForEvent({
      conceptId, conceptName, chunkId, materialId, page, time, section,
      textHint: [card?.prompt, misconception, evidence].filter(Boolean).join(' ')
    });
    const resolvedMaterialId = materialId ?? chunk?.material_id ?? null;
    const resolvedChunkId = chunkId ?? chunk?.id ?? null;
    const locator = {
      ...(page != null ? { page } : chunk?.page != null ? { page: chunk.page } : {}),
      ...(time != null ? { time } : {}),
      ...(chunk?.start_sec != null ? { start: chunk.start_sec, end: chunk.end_sec } : {}),
      ...(section ? { section } : chunk?.section_anchor ? { section: chunk.section_anchor } : {})
    };

    // Derive FSRS rating for attempt/review events if not explicitly supplied.
    let effRating = rating;
    if ((eventType === 'attempt' || eventType === 'review') && effRating == null) {
      if (correct === false) effRating = RATING.AGAIN;
      else if (correct === true && usedHint) effRating = RATING.HARD;
      else if (correct === true) effRating = RATING.GOOD;
    }

    const updatedStates = [];
    const createdCards = [];

    this.store.transaction(() => {
      const targets = concepts.length ? concepts : [null];
      for (const concept of targets) {
        const eventId = 'ev_' + randomUUID().slice(0, 12);
        this.stmt.insertEvent.run(
          eventId,
          learnerId,
          eventType,
          resolvedMaterialId,
          resolvedChunkId,
          concept?.id ?? null,
          effRating ?? null,
          correct == null ? null : (correct ? 1 : 0),
          usedHint ? 1 : 0,
          misconception || '',
          JSON.stringify(locator),
          JSON.stringify(payload || {}),
          now
        );

        if (!concept) continue;
        const prev = this.#getOrEmptyState(learnerId, concept.id);
        let status = prev.status;
        let stability = prev.stability;
        let difficulty = prev.difficulty;
        let reps = prev.reps;
        let lapses = prev.lapses;
        let independentCorrect = prev.independent_correct;
        let assistedCorrect = prev.assisted_correct;
        let wrongCount = prev.wrong_count;
        let viewCount = prev.view_count;
        let skipCount = prev.skip_count;
        let lastEvidence = prev.last_evidence;
        let lastMisconception = prev.last_misconception;
        let lastSeenAt = prev.last_seen_at;
        let lastReviewedAt = prev.last_reviewed_at;
        let nextReviewAt = prev.next_review_at;

        if (eventType === 'view') {
          viewCount += 1;
          lastSeenAt = now;
          if (!lastEvidence) lastEvidence = evidence || '浏览过原资料片段（尚未作答验证）';
        } else if (eventType === 'skip') {
          skipCount += 1;
          lastSeenAt = now;
          if (status === 'unknown') status = 'skipped';
          lastEvidence = evidence || '上次自行跳过（未独立作答验证）';
        } else if (eventType === 'hint' || eventType === 'ask') {
          lastSeenAt = now;
          if (evidence) lastEvidence = evidence;
        } else if ((eventType === 'attempt' || eventType === 'review') && effRating != null) {
          const scheduled = scheduleReview({
            stability, difficulty, reps, lapses, lastReviewedAt
          }, effRating, now);
          stability = scheduled.stability;
          difficulty = scheduled.difficulty;
          reps = scheduled.reps;
          lapses = scheduled.lapses;
          lastReviewedAt = scheduled.lastReviewedAt;
          nextReviewAt = scheduled.nextReviewAt;
          lastSeenAt = now;

          if (effRating === RATING.AGAIN) {
            wrongCount += 1;
            lastMisconception = misconception || card?.prompt || '该知识点作答错误';
            lastEvidence = evidence || `作答错误：${lastMisconception}`;
          } else if (effRating === RATING.HARD) {
            assistedCorrect += 1;
            lastEvidence = evidence || '借助提示或困难回忆后答对，保留短期复核';
          } else {
            independentCorrect += 1;
            lastEvidence = evidence || (independentCorrect >= 2
              ? `连续独立答对（累计 ${independentCorrect} 次）`
              : '首次独立答对（初步证据，待间隔巩固）');
            // Clear stale misconception once learner independently recalls twice cleanly.
            if (independentCorrect >= 2 && effRating >= RATING.GOOD) lastMisconception = '';
          }

          status = deriveStatus(prev, effRating, scheduled, {
            independent_correct: independentCorrect,
            assisted_correct: assistedCorrect,
            wrong_count: wrongCount
          });

          // Create or update a spaced-repetition review card if question/prompt info is provided.
          if (card?.prompt) {
            const existingCard = this.stmt.findCardByPrompt.get(learnerId, card.prompt, concept.id);
            if (existingCard) {
              const cardSched = scheduleReview({
                stability: existingCard.stability,
                difficulty: existingCard.difficulty,
                reps: existingCard.reps,
                lapses: existingCard.lapses,
                lastReviewedAt: existingCard.last_reviewed_at
              }, effRating, now);
              this.stmt.updateCard.run(
                effRating === RATING.AGAIN ? (misconception || existingCard.misconception) : '',
                cardSched.stability, cardSched.difficulty, cardSched.reps, cardSched.lapses,
                cardSched.lastReviewedAt, cardSched.nextReviewAt, now, existingCard.id
              );
              createdCards.push(existingCard.id);
            } else {
              const cardId = 'card_' + randomUUID().slice(0, 12);
              this.stmt.insertCard.run(
                cardId, learnerId, concept.id, resolvedMaterialId, resolvedChunkId,
                card.prompt, JSON.stringify(card.options ?? []),
                Number.isInteger(card.answer) ? card.answer : null,
                card.explanation || '',
                effRating === RATING.AGAIN ? (misconception || '') : '',
                JSON.stringify(locator),
                scheduled.stability, scheduled.difficulty, scheduled.reps, scheduled.lapses,
                scheduled.lastReviewedAt, scheduled.nextReviewAt, now, now
              );
              createdCards.push(cardId);
            }
          }
        }

        const mem = evaluateMemory({ stability, difficulty, reps, lastReviewedAt, nextReviewAt }, now);
        const masteryScore = computeMasteryScore({
          status, stability, reps,
          independent_correct: independentCorrect,
          assisted_correct: assistedCorrect,
          wrong_count: wrongCount,
          view_count: viewCount
        }, mem);

        this.stmt.upsertState.run(
          learnerId, concept.id, status, masteryScore,
          stability, difficulty, reps, lapses,
          independentCorrect, assistedCorrect, wrongCount, viewCount, skipCount,
          lastEvidence, lastMisconception, prev.user_note, prev.exclude_from_rec,
          lastSeenAt, lastReviewedAt, nextReviewAt, now
        );

        const fresh = this.stmt.getState.get(learnerId, concept.id);
        updatedStates.push(this.#formatStateRow(fresh, now));
      }
    });

    // Compute immediate follow-up recommendation (prerequisite remediation vs next advancement).
    const nextAction = this.#computeFollowUp(learnerId, updatedStates, effRating, now);
    return {
      ok: true,
      eventType,
      rating: effRating,
      updatedStates,
      reviewCardIds: createdCards,
      nextAction
    };
  }

  #computeFollowUp(learnerId, updatedStates, rating, now) {
    if (!updatedStates.length || rating == null) return null;
    const primary = updatedStates[0];
    if (rating === RATING.AGAIN) {
      // Check if any prerequisite of this concept is weak/unknown.
      const prereqs = this.getPrerequisites(primary.conceptId);
      for (const p of prereqs) {
        const st = this.stmt.getState.get(learnerId, p.id);
        const formatted = st ? this.#formatStateRow(st, now) : null;
        if (!formatted || ['unknown', 'skipped', 'needs_review'].includes(formatted.status)) {
          const chunk = this.#bestChunkForConcept(p.id);
          return {
            action: 'review_prerequisite',
            reason: `在「${primary.conceptName}」上答错，前置概念「${p.name}」尚未掌握，建议先回看前置片段。`,
            targetConcept: { id: p.id, name: p.name, status: formatted?.status ?? 'unknown' },
            evidence: chunk
          };
        }
      }
      return {
        action: 'revisit_source',
        reason: `前置知识无明显缺口，建议直接回看「${primary.conceptName}」原出处并重练。`,
        targetConcept: { id: primary.conceptId, name: primary.conceptName, status: primary.status },
        evidence: this.#bestChunkForConcept(primary.conceptId)
      };
    }
    if (rating >= RATING.GOOD) {
      const deps = this.getDependents(primary.conceptId);
      for (const d of deps) {
        const st = this.stmt.getState.get(learnerId, d.id);
        const formatted = st ? this.#formatStateRow(st, now) : null;
        if (!formatted || formatted.status !== 'mastered') {
          return {
            action: 'advance_concept',
            reason: `「${primary.conceptName}」表现良好，可进阶学习下游概念「${d.name}」。`,
            targetConcept: { id: d.id, name: d.name, status: formatted?.status ?? 'unknown' },
            evidence: this.#bestChunkForConcept(d.id)
          };
        }
      }
    }
    return {
      action: 'scheduled_review',
      reason: `已按 FSRS 遗忘曲线更新「${primary.conceptName}」的下次复习时间。`,
      targetConcept: { id: primary.conceptId, name: primary.conceptName, status: primary.status },
      nextReviewAt: primary.fsrs.nextReviewAt
    };
  }

  overrideMemory({ learnerId = 'default', conceptId, userNote, excludeFromRecommendation, status, now = Date.now() }) {
    const concept = this.resolveConcept(conceptId);
    if (!concept) throw new Error('找不到指定概念。');
    if (status && !VALID_STATUSES.has(status)) throw new Error('无效的掌握状态。');

    return this.store.transaction(() => {
      const prev = this.#getOrEmptyState(learnerId, concept.id);
      const nextNote = userNote !== undefined ? String(userNote).trim().slice(0, 500) : prev.user_note;
      const nextExclude = excludeFromRecommendation !== undefined
        ? (excludeFromRecommendation ? 1 : 0)
        : prev.exclude_from_rec;
      const nextStatus = status ?? prev.status;

      this.stmt.insertEvent.run(
        'ev_' + randomUUID().slice(0, 12),
        learnerId, 'override', null, null, concept.id, null, null, 0,
        '', '{}', JSON.stringify({ userNote: nextNote, excludeFromRecommendation: Boolean(nextExclude), status: nextStatus }), now
      );
      this.stmt.upsertState.run(
        learnerId, concept.id, nextStatus, prev.mastery_score,
        prev.stability, prev.difficulty, prev.reps, prev.lapses,
        prev.independent_correct, prev.assisted_correct, prev.wrong_count,
        prev.view_count, prev.skip_count,
        userNote ? `学习者自注：${nextNote}` : prev.last_evidence,
        prev.last_misconception, nextNote, nextExclude,
        prev.last_seen_at, prev.last_reviewed_at, prev.next_review_at, now
      );
      return this.#formatStateRow(this.stmt.getState.get(learnerId, concept.id), now);
    });
  }

  recordQuizAttempt({ learnerId = 'default', quiz, answers, usedHint = false, now = Date.now() }) {
    if (!quiz?.questions?.length) return { updatedStates: [], reviewCardIds: [], nextAction: null };
    const results = [];
    for (let i = 0; i < quiz.questions.length; i++) {
      const q = quiz.questions[i];
      const chosen = answers[i];
      const correct = chosen === q.answer;
      const misconception = correct
        ? ''
        : `误选「${q.options[chosen]}」（正确：「${q.options[q.answer]}」）— ${q.prompt.slice(0, 100)}`;
      const res = this.recordEvent({
        learnerId,
        eventType: 'attempt',
        materialId: quiz.id,
        page: quiz.page ?? null,
        time: quiz.time ?? null,
        section: quiz.section ?? null,
        correct,
        usedHint,
        misconception,
        evidence: correct
          ? (usedHint ? `借助提示答对：${q.prompt.slice(0, 80)}` : `独立答对：${q.prompt.slice(0, 80)}`)
          : misconception,
        card: { prompt: q.prompt, options: q.options, answer: q.answer, explanation: q.explanation },
        now
      });
      results.push(res);
    }
    const mergedStates = new Map();
    const cardIds = [];
    let primaryNext = null;
    for (const r of results) {
      for (const s of r.updatedStates) mergedStates.set(s.conceptId, s);
      cardIds.push(...r.reviewCardIds);
      if (r.nextAction?.action === 'review_prerequisite' || !primaryNext) primaryNext = r.nextAction;
    }
    return {
      updatedStates: [...mergedStates.values()],
      reviewCardIds: [...new Set(cardIds)],
      nextAction: primaryNext
    };
  }

  getLearnerState({ learnerId = 'default', series = '', now = Date.now() } = {}) {
    const rows = this.stmt.listStates.all(learnerId);
    let allowedConceptIds = null;
    if (series) {
      const conceptRows = this.store.listConcepts({ series, limit: 500 });
      allowedConceptIds = new Set(conceptRows.map(c => c.id));
    }
    const concepts = rows
      .filter(r => !allowedConceptIds || allowedConceptIds.has(r.concept_id))
      .map(r => this.#formatStateRow(r, now));

    const summary = {
      totalTracked: concepts.length,
      mastered: concepts.filter(c => c.status === 'mastered').length,
      learning: concepts.filter(c => c.status === 'learning').length,
      needsReview: concepts.filter(c => c.status === 'needs_review').length,
      skipped: concepts.filter(c => c.status === 'skipped').length,
      dueCount: concepts.filter(c => c.fsrs.isDue).length,
      averageMastery: concepts.length
        ? Math.round(concepts.reduce((s, c) => s + c.masteryScore, 0) / concepts.length)
        : 0
    };
    return { learnerId, series, asOf: now, summary, concepts };
  }

  getReviewQueue({ learnerId = 'default', series = '', includeUpcoming = false, limit = 20, now = Date.now() } = {}) {
    const rows = this.stmt.listCards.all(learnerId);
    const items = [];
    for (const r of rows) {
      if (series && r.material_series !== series) continue;
      const stateRow = r.concept_id ? this.stmt.getState.get(learnerId, r.concept_id) : null;
      if (stateRow?.exclude_from_rec) continue;
      const mem = evaluateMemory({
        stability: r.stability,
        difficulty: r.difficulty,
        reps: r.reps,
        lastReviewedAt: r.last_reviewed_at,
        nextReviewAt: r.next_review_at
      }, now);
      const isDue = now >= r.next_review_at || mem.retrievability < 0.85 || Boolean(r.misconception);
      if (!includeUpcoming && !isDue) continue;
      const urgency = (r.misconception ? 100 : 0) + (mem.isDue ? 50 : 0) + mem.overdueDays * 10 + (1 - mem.retrievability) * 40;
      items.push({
        cardId: r.id,
        conceptId: r.concept_id,
        conceptName: r.canonical_name || '',
        materialId: r.material_id,
        materialName: r.material_name || '',
        kind: r.material_kind || '',
        chunkId: r.chunk_id,
        locator: JSON.parse(r.locator_json || '{}'),
        prompt: r.prompt,
        options: JSON.parse(r.options_json || '[]'),
        answer: r.answer,
        explanation: r.explanation,
        misconception: r.misconception,
        isDue,
        urgency: Number(urgency.toFixed(2)),
        fsrs: {
          stability: r.stability,
          difficulty: r.difficulty,
          retrievability: mem.retrievability,
          reps: r.reps,
          lapses: r.lapses,
          overdueDays: mem.overdueDays,
          nextReviewAt: r.next_review_at
        }
      });
    }
    items.sort((a, b) => b.urgency - a.urgency || a.fsrs.nextReviewAt - b.fsrs.nextReviewAt);
    return { learnerId, asOf: now, totalDue: items.filter(i => i.isDue).length, items: items.slice(0, limit) };
  }

  submitCardReview({ learnerId = 'default', cardId, rating, selectedOption = null, misconception = '', now = Date.now() }) {
    const card = this.stmt.getCard.get(cardId);
    if (!card || card.learner_id !== learnerId) throw new Error('找不到指定复习卡片。');
    const options = JSON.parse(card.options_json || '[]');
    let effRating = rating;
    let derivedMisconception = misconception;
    if (effRating == null && Number.isInteger(selectedOption) && Number.isInteger(card.answer)) {
      const correct = selectedOption === card.answer;
      effRating = correct ? RATING.GOOD : RATING.AGAIN;
      if (!correct && !derivedMisconception) {
        derivedMisconception = `复习误选「${options[selectedOption] ?? selectedOption}」（正确：「${options[card.answer] ?? card.answer}」）`;
      }
    }
    if (![1, 2, 3, 4].includes(effRating)) throw new Error('请提供有效的复习评分 (1–4) 或选项索引。');

    const prevCardMem = evaluateMemory(card, now);
    const cardSched = scheduleReview({
      stability: card.stability,
      difficulty: card.difficulty,
      reps: card.reps,
      lapses: card.lapses,
      lastReviewedAt: card.last_reviewed_at
    }, effRating, now);

    this.stmt.updateCard.run(
      effRating === RATING.AGAIN ? (derivedMisconception || card.misconception || '复习再次答错') : '',
      cardSched.stability, cardSched.difficulty, cardSched.reps, cardSched.lapses,
      cardSched.lastReviewedAt, cardSched.nextReviewAt, now, card.id
    );

    const locator = JSON.parse(card.locator_json || '{}');
    const eventResult = this.recordEvent({
      learnerId,
      eventType: 'review',
      materialId: card.material_id,
      chunkId: card.chunk_id,
      conceptId: card.concept_id,
      page: locator.page ?? null,
      time: locator.time ?? null,
      section: locator.section ?? null,
      rating: effRating,
      correct: effRating >= RATING.HARD,
      usedHint: effRating === RATING.HARD,
      misconception: derivedMisconception,
      evidence: effRating === RATING.AGAIN ? '复习答错，留在重练队列' : `复习通过（间隔 ${cardSched.intervalDays} 天）`,
      now
    });

    return {
      cardId: card.id,
      rating: effRating,
      previousRetrievability: prevCardMem.retrievability,
      schedule: cardSched,
      conceptState: eventResult.updatedStates[0] ?? null,
      nextAction: eventResult.nextAction
    };
  }

  /**
   * Deterministic adaptive recommendation engine:
   * Given the same materials and goal, produces substantively different,
   * source-anchored study paths for a fresh learner vs a learner with misconceptions or mastery.
   */
  buildAdaptivePlan({
    learnerId = 'default',
    goal = '',
    materialIds = null,
    series = '',
    budgetMinutes = 20,
    now = Date.now()
  }) {
    const allowedIds = Array.isArray(materialIds) && materialIds.length ? new Set(materialIds) : null;
    const budget = Math.max(5, Math.min(180, Number(budgetMinutes) || 20));
    const stateMap = new Map(
      this.stmt.listStates.all(learnerId).map(r => [r.concept_id, this.#formatStateRow(r, now)])
    );

    const search = goal.trim()
      ? this.store.searchChunks({ query: goal, materialIds: allowedIds ? [...allowedIds] : null, series, limit: 16 })
      : { results: [], matchedConcepts: [], disambiguation: null };

    // Collect relevant concepts from query hits.
    const targetConcepts = new Map(); // conceptId -> { id, name, weight }
    for (const cname of search.matchedConcepts) {
      const c = this.resolveConcept(cname);
      if (c) targetConcepts.set(c.id, { id: c.id, name: c.canonical_name, weight: 3.0 });
    }
    for (const hit of search.results) {
      for (const cname of hit.concepts ?? []) {
        const c = this.resolveConcept(cname);
        if (c && !targetConcepts.has(c.id)) {
          targetConcepts.set(c.id, { id: c.id, name: c.canonical_name, weight: 1.5 });
        }
      }
    }

    // If no goal given, pull concepts from due reviews and available library materials.
    if (!targetConcepts.size) {
      for (const c of this.store.listConcepts({ series, limit: 12 })) {
        targetConcepts.set(c.id, { id: c.id, name: c.canonicalName, weight: 1.0 });
      }
    }

    const planSteps = [];
    const usedChunks = new Set();
    const skippedMastered = [];
    const warnings = [];
    let usedMinutes = 0;

    const pushStep = (chunk, meta) => {
      if (!chunk || usedChunks.has(chunk.chunkId)) return false;
      const minutes = estimateChunkMinutes(chunk);
      if (planSteps.length > 0 && usedMinutes + minutes > budget) return false;
      usedChunks.add(chunk.chunkId);
      usedMinutes += minutes;
      planSteps.push({
        step: planSteps.length + 1,
        chunkId: chunk.chunkId,
        materialId: chunk.materialId,
        materialName: chunk.materialName,
        kind: chunk.kind,
        headingPath: chunk.headingPath,
        locator: chunk.locator,
        page: chunk.page,
        start: chunk.start,
        end: chunk.end,
        section: chunk.section,
        snippet: chunk.snippet,
        estimatedMinutes: minutes,
        ...meta
      });
      return true;
    };

    // Priority 1: Target concepts with exposed misconceptions OR missing prerequisites.
    for (const tc of targetConcepts.values()) {
      const st = stateMap.get(tc.id);
      if (st?.excludeFromRecommendation) continue;

      if (st?.status === 'needs_review') {
        // Check weak prerequisites first.
        for (const p of this.getPrerequisites(tc.id)) {
          const pst = stateMap.get(p.id);
          if (pst?.excludeFromRecommendation) continue;
          if (!pst || ['unknown', 'skipped', 'needs_review'].includes(pst.status)) {
            const pChunk = this.#bestChunkForConcept(p.id, allowedIds, series);
            pushStep(pChunk, {
              category: 'prerequisite_remediation',
              conceptId: p.id,
              conceptName: p.name,
              masteryStatus: pst?.status ?? 'unknown',
              reason: `针对「${tc.name}」的错因（${st.lastMisconception || '薄弱待巩固'}），先补前置知识「${p.name}」。`
            });
          }
        }
        const cChunk = this.#bestChunkForConcept(tc.id, allowedIds, series, usedChunks);
        pushStep(cChunk, {
          category: 'misconception_remediation',
          conceptId: tc.id,
          conceptName: tc.name,
          masteryStatus: st.status,
          misconception: st.lastMisconception,
          reason: `此前在「${tc.name}」暴露误解（${st.lastMisconception || '答错待重练'}），需回到原出处精读并重测。`
        });
      }
    }

    // Priority 2: Due FSRS reviews related to goal or course.
    const dueQueue = this.getReviewQueue({ learnerId, series, limit: 6, now });
    for (const card of dueQueue.items) {
      if (!card.isDue) continue;
      if (targetConcepts.size && card.conceptId && !targetConcepts.has(card.conceptId) && goal.trim()) continue;
      const chunk = card.chunkId
        ? this.#findChunkByLocator({ chunkId: card.chunkId })
        : card.conceptId ? this.#bestChunkForConcept(card.conceptId, allowedIds, series) : null;
      if (chunk) {
        const formattedChunk = chunk.locator ? chunk : this.#bestChunkForConcept(card.conceptId, allowedIds, series);
        pushStep(formattedChunk, {
          category: 'spaced_review',
          conceptId: card.conceptId,
          conceptName: card.conceptName,
          cardId: card.cardId,
          masteryStatus: 'due_review',
          reason: `遗忘曲线到期巩固（当前记忆保留率 ${Math.round(card.fsrs.retrievability * 100)}%）：${card.prompt.slice(0, 60)}`
        });
      }
    }

    // Priority 3: Remaining target concepts — skip mastered (suggest advancement instead), flag skipped, schedule new/learning.
    for (const tc of targetConcepts.values()) {
      const st = stateMap.get(tc.id);
      if (st?.excludeFromRecommendation) continue;

      if (st?.status === 'mastered' && !st.fsrs.isDue) {
        skippedMastered.push({
          conceptId: tc.id,
          conceptName: tc.name,
          masteryScore: st.masteryScore,
          reason: `已独立掌握（掌握度 ${st.masteryScore}%），跳过基础重看`
        });
        // Recommend downstream advancement concept instead!
        for (const dep of this.getDependents(tc.id)) {
          const dst = stateMap.get(dep.id);
          if (!dst || dst.status !== 'mastered') {
            const depChunk = this.#bestChunkForConcept(dep.id, allowedIds, series);
            pushStep(depChunk, {
              category: 'advancement',
              conceptId: dep.id,
              conceptName: dep.name,
              masteryStatus: dst?.status ?? 'unknown',
              reason: `你已掌握「${tc.name}」，直接进阶学习下游概念「${dep.name}」。`
            });
          }
        }
        continue;
      }

      // Check prerequisites gently for unstudied target concepts (warn without forcing detour if budget tight).
      for (const p of this.getPrerequisites(tc.id)) {
        const pst = stateMap.get(p.id);
        if (!pst || pst.status === 'unknown') {
          warnings.push(`学习「${tc.name}」前建议确认已了解前置概念「${p.name}」。`);
        }
      }

      const chunk = this.#bestChunkForConcept(tc.id, allowedIds, series);
      if (st?.status === 'skipped') {
        pushStep(chunk, {
          category: 'verify_skipped',
          conceptId: tc.id,
          conceptName: tc.name,
          masteryStatus: 'skipped',
          reason: `「${tc.name}」上次自行跳过且尚未做题验证，建议先看关键片段并做一题确认。`
        });
      } else if (st?.status === 'learning') {
        pushStep(chunk, {
          category: 'consolidate',
          conceptId: tc.id,
          conceptName: tc.name,
          masteryStatus: 'learning',
          reason: `「${tc.name}」目前处于初步理解阶段（掌握度 ${st.masteryScore}%），建议结合原出处再巩固。`
        });
      } else {
        pushStep(chunk, {
          category: 'new_learning',
          conceptId: tc.id,
          conceptName: tc.name,
          masteryStatus: 'unknown',
          reason: `围绕当前目标首次学习「${tc.name}」，从原资料核心出处入手。`
        });
      }
    }

    // Priority 4: Fill remaining hits directly from FTS search if target concepts didn't cover everything.
    for (const hit of search.results) {
      if (usedMinutes >= budget || planSteps.length >= 8) break;
      pushStep(hit, {
        category: 'direct_match',
        conceptName: hit.concepts?.[0] ?? '',
        masteryStatus: 'unknown',
        reason: `与目标直接匹配的原文片段（${hit.reasons.join(' / ')}）。`
      });
    }

    return {
      learnerId,
      goal,
      budgetMinutes: budget,
      estimatedMinutes: usedMinutes,
      asOf: now,
      steps: planSteps,
      skippedMastered,
      warnings: [...new Set(warnings)],
      disambiguation: search.disambiguation
    };
  }

  /**
   * Compact structured learner memory injected into LLM prompts (replaces dumping raw chat logs).
   */
  buildPromptContext({ learnerId = 'default', goal = '', materialIds = null, now = Date.now() }) {
    const plan = this.buildAdaptivePlan({ learnerId, goal, materialIds, budgetMinutes: 30, now });
    const state = this.getLearnerState({ learnerId, now });
    const active = state.concepts.filter(c => !c.excludeFromRecommendation);

    return {
      learnerId,
      summary: state.summary,
      misconceptions: active
        .filter(c => c.status === 'needs_review' && c.lastMisconception)
        .slice(0, 5)
        .map(c => ({ concept: c.conceptName, misconception: c.lastMisconception, userNote: c.userNote || undefined })),
      mastered: active.filter(c => c.status === 'mastered').slice(0, 8).map(c => c.conceptName),
      skippedUnverified: active.filter(c => c.status === 'skipped').slice(0, 5).map(c => c.conceptName),
      dueReviews: active.filter(c => c.fsrs.isDue).slice(0, 5).map(c => ({
        concept: c.conceptName,
        retrievability: c.fsrs.retrievability
      })),
      recommendedPrioritySteps: plan.steps.slice(0, 5).map(s => ({
        materialName: s.materialName,
        locator: s.locator.label,
        category: s.category,
        concept: s.conceptName,
        reason: s.reason
      })),
      priorityChunks: plan.steps
        .filter(s => ['prerequisite_remediation', 'misconception_remediation', 'spaced_review', 'advancement'].includes(s.category))
        .slice(0, 4)
    };
  }
}
