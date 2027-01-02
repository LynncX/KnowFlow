// Intent-driven PDF annotations persisted in SQLite (Issue #5).
// Highlights != Knowledge points: only annotations explicitly marked as
// intent='remember' create an FSRS review card, preventing review debt.
// Anchored by (material_id, sha256, page, rects, exact, prefix, suffix) so
// re-importing a modified same-name PDF isolates stale highlights cleanly.
import { randomUUID } from 'node:crypto';

export const VALID_INTENTS = new Set(['highlight', 'important', 'confused', 'remember']);

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pdf_annotations (
  id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL DEFAULT 'me',
  material_id TEXT NOT NULL,
  sha256 TEXT NOT NULL DEFAULT '',
  page INTEGER NOT NULL CHECK(page >= 1),
  exact TEXT NOT NULL,
  prefix TEXT NOT NULL DEFAULT '',
  suffix TEXT NOT NULL DEFAULT '',
  rects_json TEXT NOT NULL DEFAULT '[]',
  intent TEXT NOT NULL DEFAULT 'highlight',
  note TEXT NOT NULL DEFAULT '',
  review_card_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_annotations_lookup
  ON pdf_annotations(learner_id, material_id, sha256, page, created_at);
`;

function sanitizeRects(rects) {
  if (!Array.isArray(rects)) return [];
  const out = [];
  for (const r of rects.slice(0, 64)) {
    if (!Array.isArray(r) || r.length !== 4) continue;
    const nums = r.map(Number);
    if (!nums.every(Number.isFinite)) continue;
    const [x, y, w, h] = nums;
    if (w <= 0 || h <= 0 || x < 0 || y < 0 || x > 1 || y > 1) continue;
    out.push([
      Number(Math.min(1, Math.max(0, x)).toFixed(4)),
      Number(Math.min(1, Math.max(0, y)).toFixed(4)),
      Number(Math.min(1, Math.max(0, w)).toFixed(4)),
      Number(Math.min(1, Math.max(0, h)).toFixed(4))
    ]);
  }
  return out;
}

function hydrate(row) {
  if (!row) return null;
  return {
    id: row.id,
    learnerId: row.learner_id,
    materialId: row.material_id,
    sha256: row.sha256,
    page: row.page,
    exact: row.exact,
    prefix: row.prefix,
    suffix: row.suffix,
    rects: JSON.parse(row.rects_json || '[]'),
    intent: row.intent,
    note: row.note,
    reviewCardId: row.review_card_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export class AnnotationStore {
  constructor(store, learner = null) {
    this.store = store;
    this.learner = learner;
    this.db = store.db;
    this.db.exec(SCHEMA_SQL);
    this.#prepare();
  }

  #prepare() {
    const db = this.db;
    this.stmt = {
      insert: db.prepare(`
        INSERT INTO pdf_annotations
          (id, learner_id, material_id, sha256, page, exact, prefix, suffix, rects_json, intent, note, review_card_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      get: db.prepare('SELECT * FROM pdf_annotations WHERE id = ?'),
      update: db.prepare(`
        UPDATE pdf_annotations
        SET intent = ?, note = ?, review_card_id = ?, updated_at = ?
        WHERE id = ?
      `),
      remove: db.prepare('DELETE FROM pdf_annotations WHERE id = ?')
    };
  }

  #promoteToReviewCard({ learnerId, materialId, page, exact, note, now }) {
    if (!this.learner) return '';
    const prompt = note
      ? `回顾第 ${page} 页要点：${note}（原文：「${exact.slice(0, 80)}」）`
      : `请用自己的话解释第 ${page} 页标注内容：「${exact.slice(0, 100)}」`;
    // Provide a concise fallback conceptName so unindexed pages still receive an FSRS card.
    const conceptName = exact.replace(/\s+/g, ' ').trim().slice(0, 28) || `第${page}页批注`;
    const res = this.learner.recordEvent({
      learnerId,
      eventType: 'attempt',
      materialId,
      conceptName,
      page,
      correct: false,
      misconception: note || `主动标记「想记住」：${exact.slice(0, 80)}`,
      evidence: `从第 ${page} 页批注加入复习队列`,
      card: {
        prompt,
        options: [],
        explanation: note ? `个人便签：${note}\n原文：${exact}` : `原文摘录：${exact}`
      },
      now
    });
    return res.reviewCardIds?.[0] || '';
  }

  create({
    learnerId = 'me',
    materialId,
    sha256 = '',
    page,
    exact,
    prefix = '',
    suffix = '',
    rects = [],
    intent = 'highlight',
    note = '',
    now = Date.now()
  }) {
    if (!materialId || typeof materialId !== 'string') throw new Error('缺少资料 ID。');
    if (!Number.isInteger(page) || page < 1) throw new Error('页码必须为正整数。');
    const cleanExact = String(exact ?? '').trim().slice(0, 1000);
    if (!cleanExact) throw new Error('批注原文不能为空。');
    if (!VALID_INTENTS.has(intent)) throw new Error('无效的批注意图类型。');

    const mat = this.store.getMaterial(materialId);
    const fingerprint = sha256 || mat?.sha256 || '';
    const cleanNote = String(note ?? '').trim().slice(0, 2000);
    const cleanRects = sanitizeRects(rects);
    const id = 'ann_' + randomUUID().slice(0, 12);

    let reviewCardId = '';
    if (intent === 'remember') {
      reviewCardId = this.#promoteToReviewCard({
        learnerId, materialId, page, exact: cleanExact, note: cleanNote, now
      });
    }

    this.stmt.insert.run(
      id,
      learnerId,
      materialId,
      fingerprint,
      page,
      cleanExact,
      String(prefix ?? '').slice(0, 120),
      String(suffix ?? '').slice(0, 120),
      JSON.stringify(cleanRects),
      intent,
      cleanNote,
      reviewCardId,
      now,
      now
    );
    return hydrate(this.stmt.get.get(id));
  }

  list({ learnerId = 'me', materialId, sha256 = '', page = null } = {}) {
    if (!materialId) throw new Error('缺少资料 ID。');
    const mat = this.store.getMaterial(materialId);
    const activeSha = sha256 || mat?.sha256 || '';

    const conds = ['learner_id = ?', 'material_id = ?'];
    const params = [learnerId, materialId];
    if (activeSha) {
      conds.push('sha256 = ?');
      params.push(activeSha);
    }
    if (Number.isInteger(page) && page >= 1) {
      conds.push('page = ?');
      params.push(page);
    }
    const rows = this.db.prepare(`
      SELECT * FROM pdf_annotations
      WHERE ${conds.join(' AND ')}
      ORDER BY page ASC, created_at ASC
    `).all(...params);
    return rows.map(hydrate);
  }

  update(id, { learnerId = 'me', intent, note, now = Date.now() }) {
    const existing = this.stmt.get.get(id);
    if (!existing || existing.learner_id !== learnerId) throw new Error('找不到指定批注。');
    const nextIntent = intent !== undefined ? intent : existing.intent;
    if (!VALID_INTENTS.has(nextIntent)) throw new Error('无效的批注意图类型。');
    const nextNote = note !== undefined ? String(note).trim().slice(0, 2000) : existing.note;

    let reviewCardId = existing.review_card_id || '';
    // Only promote to FSRS review queue when explicitly marked 'remember' and not yet linked.
    if (nextIntent === 'remember' && !reviewCardId) {
      reviewCardId = this.#promoteToReviewCard({
        learnerId,
        materialId: existing.material_id,
        page: existing.page,
        exact: existing.exact,
        note: nextNote,
        now
      });
    }

    this.stmt.update.run(nextIntent, nextNote, reviewCardId, now, id);
    return hydrate(this.stmt.get.get(id));
  }

  remove(id, { learnerId = 'me' } = {}) {
    const existing = this.stmt.get.get(id);
    if (!existing || existing.learner_id !== learnerId) return { ok: true, removed: false };
    const res = this.stmt.remove.run(id);
    return { ok: true, removed: res.changes > 0 };
  }
}
