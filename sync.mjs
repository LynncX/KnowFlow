// Multi-device pairing, incremental offline sync, reading handoff,
// and mobile classroom photo/note capture engine for KnowFlow.
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { buildMaterialIndex } from './media.mjs';

const SYNC_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sync_devices (
  id TEXT PRIMARY KEY,
  device_name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'android',
  token_hash TEXT NOT NULL UNIQUE,
  last_sync_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_handoff (
  learner_id TEXT PRIMARY KEY,
  material_id TEXT NOT NULL,
  material_name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  locator_json TEXT NOT NULL DEFAULT '{}',
  device_id TEXT NOT NULL DEFAULT 'desktop',
  device_name TEXT NOT NULL DEFAULT '桌面端',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_applied_ops (
  op_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS captured_notes (
  id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL DEFAULT 'default',
  material_id TEXT,
  title TEXT NOT NULL,
  note_text TEXT NOT NULL DEFAULT '',
  image_relpath TEXT NOT NULL DEFAULT '',
  series TEXT NOT NULL DEFAULT '移动采集',
  device_id TEXT NOT NULL DEFAULT 'mobile',
  created_at INTEGER NOT NULL
);
`;

const PAIR_TTL_MS = 5 * 60_000;

function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function isPrivateHost(hostHeader = '') {
  const host = hostHeader.replace(/:\d+$/, '').toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]') return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

export function listLanAddresses() {
  const out = [];
  const nets = networkInterfaces();
  for (const [name, list] of Object.entries(nets)) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal) {
        out.push({ interface: name, address: info.address });
      }
    }
  }
  return out;
}

export class SyncEngine {
  constructor(store, learner, directory) {
    this.store = store;
    this.learner = learner;
    this.db = store.db;
    this.directory = directory;
    this.pendingCodes = new Map(); // code -> { expiresAt, createdAt }
    this.db.exec(SYNC_SCHEMA_SQL);
    this.#prepareStatements();
  }

  #prepareStatements() {
    const db = this.db;
    this.stmt = {
      insertDevice: db.prepare(`
        INSERT INTO sync_devices (id, device_name, platform, token_hash, last_sync_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `),
      findDeviceByHash: db.prepare('SELECT * FROM sync_devices WHERE token_hash = ?'),
      listDevices: db.prepare('SELECT id, device_name, platform, last_sync_at, created_at FROM sync_devices ORDER BY created_at DESC'),
      touchDevice: db.prepare('UPDATE sync_devices SET last_sync_at = ? WHERE id = ?'),
      deleteDevice: db.prepare('DELETE FROM sync_devices WHERE id = ?'),
      upsertHandoff: db.prepare(`
        INSERT INTO sync_handoff (learner_id, material_id, material_name, kind, locator_json, device_id, device_name, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(learner_id) DO UPDATE SET
          material_id=excluded.material_id,
          material_name=excluded.material_name,
          kind=excluded.kind,
          locator_json=excluded.locator_json,
          device_id=excluded.device_id,
          device_name=excluded.device_name,
          updated_at=excluded.updated_at
        WHERE excluded.updated_at >= sync_handoff.updated_at
      `),
      getHandoff: db.prepare('SELECT * FROM sync_handoff WHERE learner_id = ?'),
      hasOp: db.prepare('SELECT 1 FROM sync_applied_ops WHERE op_id = ?'),
      insertOp: db.prepare('INSERT OR IGNORE INTO sync_applied_ops (op_id, device_id, learner_id, applied_at) VALUES (?, ?, ?, ?)'),
      insertCapture: db.prepare(`
        INSERT INTO captured_notes (id, learner_id, material_id, title, note_text, image_relpath, series, device_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      listCaptures: db.prepare('SELECT * FROM captured_notes WHERE learner_id = ? ORDER BY created_at DESC LIMIT ?')
    };
  }

  #pruneCodes(now) {
    for (const [code, info] of this.pendingCodes) {
      if (info.expiresAt <= now) this.pendingCodes.delete(code);
    }
  }

  startPairing(now = Date.now()) {
    this.#pruneCodes(now);
    const code = String(randomInt(100000, 1000000));
    const expiresAt = now + PAIR_TTL_MS;
    this.pendingCodes.set(code, { createdAt: now, expiresAt });
    return {
      code,
      expiresAt,
      ttlSeconds: Math.round(PAIR_TTL_MS / 1000),
      addresses: listLanAddresses()
    };
  }

  completePairing({ code, deviceName = 'Android 手机', platform = 'android', now = Date.now() }) {
    this.#pruneCodes(now);
    const cleanCode = String(code ?? '').trim();
    const pending = this.pendingCodes.get(cleanCode);
    if (!pending) throw new Error('配对码无效或已过期，请在桌面端重新生成。');
    this.pendingCodes.delete(cleanCode);

    const id = 'dev_' + randomUUID().slice(0, 12);
    const token = 'kf_' + randomBytes(24).toString('base64url');
    const cleanName = String(deviceName || 'Android 手机').trim().slice(0, 60) || 'Android 手机';
    const cleanPlatform = ['android', 'ios', 'tablet', 'web', 'desktop'].includes(platform) ? platform : 'android';
    this.stmt.insertDevice.run(id, cleanName, cleanPlatform, hashToken(token), now, now);
    return {
      deviceId: id,
      deviceName: cleanName,
      platform: cleanPlatform,
      token,
      pairedAt: now
    };
  }

  authenticateToken(authHeader = '') {
    const m = /^Bearer\s+(\S+)$/i.exec(String(authHeader || '').trim());
    if (!m) return null;
    const dev = this.stmt.findDeviceByHash.get(hashToken(m[1]));
    if (!dev) return null;
    return { id: dev.id, deviceName: dev.device_name, platform: dev.platform, lastSyncAt: dev.last_sync_at };
  }

  listDevices() {
    return this.stmt.listDevices.all().map(d => ({
      deviceId: d.id,
      deviceName: d.device_name,
      platform: d.platform,
      lastSyncAt: d.last_sync_at,
      createdAt: d.created_at
    }));
  }

  revokeDevice(deviceId) {
    const res = this.stmt.deleteDevice.run(deviceId);
    return { ok: true, removed: res.changes > 0 };
  }

  updateHandoff({ learnerId = 'default', materialId, locator = {}, deviceId = 'desktop', deviceName = '桌面端', updatedAt = Date.now() }) {
    const mat = this.store.getMaterial(materialId);
    if (!mat) throw new Error('找不到指定学习资料。');
    this.stmt.upsertHandoff.run(
      learnerId,
      mat.id,
      mat.name,
      mat.kind,
      JSON.stringify(locator || {}),
      deviceId,
      deviceName,
      updatedAt
    );
    return this.getHandoff(learnerId);
  }

  getHandoff(learnerId = 'default') {
    const row = this.stmt.getHandoff.get(learnerId);
    if (!row) return null;
    return {
      learnerId: row.learner_id,
      materialId: row.material_id,
      materialName: row.material_name,
      kind: row.kind,
      locator: JSON.parse(row.locator_json || '{}'),
      deviceId: row.device_id,
      deviceName: row.device_name,
      updatedAt: row.updated_at
    };
  }

  /**
   * Build an offline-ready sync bundle for mobile devices:
   * includes materials metadata, FSRS review queue (due + upcoming), learner state,
   * cross-device handoff checkpoint, and recent captures.
   */
  pullBundle({ learnerId = 'default', device = null, since = 0, now = Date.now() }) {
    if (device?.id) this.stmt.touchDevice.run(now, device.id);
    const materials = this.store.listMaterials().map(m => ({
      id: m.id,
      name: m.name,
      kind: m.kind,
      series: m.series || '',
      pages: m.pages?.length ?? m.pageCount ?? null,
      duration: m.duration ?? null,
      sections: m.sections?.length ?? null,
      outline: (m.outline ?? []).slice(0, 60),
      updatedAt: m.updatedAt
    }));
    const state = this.learner.getLearnerState({ learnerId, now });
    const reviewQueue = this.learner.getReviewQueue({ learnerId, includeUpcoming: true, limit: 60, now });
    const handoff = this.getHandoff(learnerId);
    const captures = this.stmt.listCaptures.all(learnerId, 20).map(c => ({
      id: c.id,
      materialId: c.material_id,
      title: c.title,
      noteText: c.note_text,
      series: c.series,
      deviceId: c.device_id,
      createdAt: c.created_at
    }));
    return {
      serverTime: now,
      since,
      learnerId,
      device: device ? { deviceId: device.id, deviceName: device.deviceName } : null,
      handoff,
      materials,
      state,
      reviewQueue,
      captures
    };
  }

  /**
   * Idempotently apply offline mobile operations (review submissions, learning events, handoff).
   */
  pushOperations({ learnerId = 'default', device = null, operations = [], now = Date.now() }) {
    if (!Array.isArray(operations) || operations.length > 200) {
      throw new Error('每次最多同步 200 条离线操作。');
    }
    const deviceId = device?.id ?? 'mobile';
    const deviceName = device?.deviceName ?? '移动端';
    if (device?.id) this.stmt.touchDevice.run(now, device.id);

    const applied = [];
    const skipped = [];
    const failed = [];

    for (const op of operations) {
      const opId = String(op?.opId || '').trim();
      if (!opId) {
        failed.push({ opId: '', error: '缺少 opId' });
        continue;
      }
      if (this.stmt.hasOp.get(opId)) {
        skipped.push(opId);
        continue;
      }
      const ts = Number.isFinite(Number(op.timestamp)) ? Number(op.timestamp) : now;
      try {
        if (op.type === 'review_submit') {
          const result = this.learner.submitCardReview({
            learnerId,
            cardId: op.cardId,
            rating: Number.isInteger(op.rating) ? op.rating : null,
            selectedOption: Number.isInteger(op.selectedOption) ? op.selectedOption : null,
            misconception: op.misconception || '',
            now: ts
          });
          this.stmt.insertOp.run(opId, deviceId, learnerId, now);
          applied.push({ opId, type: op.type, result });
        } else if (op.type === 'event') {
          const result = this.learner.recordEvent({
            learnerId,
            eventType: op.eventType,
            materialId: op.materialId ?? null,
            chunkId: op.chunkId ?? null,
            conceptId: op.conceptId ?? null,
            conceptName: op.conceptName ?? null,
            page: Number.isInteger(op.page) ? op.page : null,
            time: Number.isFinite(op.time) ? op.time : null,
            section: op.section ?? null,
            rating: Number.isInteger(op.rating) ? op.rating : null,
            correct: typeof op.correct === 'boolean' ? op.correct : null,
            usedHint: Boolean(op.usedHint),
            misconception: op.misconception || '',
            evidence: op.evidence || '',
            card: op.card ?? null,
            now: ts
          });
          this.stmt.insertOp.run(opId, deviceId, learnerId, now);
          applied.push({ opId, type: op.type, result });
        } else if (op.type === 'handoff') {
          const result = this.updateHandoff({
            learnerId,
            materialId: op.materialId,
            locator: op.locator ?? {},
            deviceId,
            deviceName,
            updatedAt: ts
          });
          this.stmt.insertOp.run(opId, deviceId, learnerId, now);
          applied.push({ opId, type: op.type, result });
        } else {
          failed.push({ opId, error: `未知离线操作类型：${op.type}` });
        }
      } catch (err) {
        failed.push({ opId, error: err.message });
      }
    }

    return {
      serverTime: now,
      learnerId,
      appliedCount: applied.length,
      skippedDuplicates: skipped.length,
      failedCount: failed.length,
      applied,
      skipped,
      failed,
      state: this.learner.getLearnerState({ learnerId, now }),
      reviewQueue: this.learner.getReviewQueue({ learnerId, includeUpcoming: true, limit: 60, now })
    };
  }

  /**
   * Mobile field capture: save classroom blackboard/slide photo + note text,
   * automatically indexing it as a searchable Markdown material in SQLite FTS5.
   */
  async captureClassroomNote({
    learnerId = 'default',
    title = '',
    noteText = '',
    series = '移动现场采集',
    imageBase64 = '',
    deviceId = 'mobile',
    onMaterialSaved = null,
    now = Date.now()
  }) {
    const cleanTitle = String(title || '').trim().slice(0, 100)
      || `课堂随手拍 ${new Date(now).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
    const cleanNote = String(noteText || '').trim().slice(0, 20_000);
    if (!cleanNote && !imageBase64) throw new Error('请拍摄板书照片或输入课堂笔记内容。');

    const captureId = 'cap_' + randomUUID().slice(0, 12);
    const materialId = randomUUID();
    const matDir = join(this.directory, materialId);
    await mkdir(matDir, { recursive: true, mode: 0o700 });

    let imageRel = '';
    if (imageBase64) {
      const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(imageBase64.trim());
      const ext = m ? (m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase()) : 'jpg';
      const rawB64 = m ? m[2] : imageBase64.trim();
      const buf = Buffer.from(rawB64, 'base64');
      if (buf.length > 10 * 1024 * 1024) throw new Error('单张采集图片不能超过 10 MiB。');
      if (buf.length > 0) {
        imageRel = `${materialId}/capture.${ext}`;
        await writeFile(join(matDir, `capture.${ext}`), buf, { mode: 0o600 });
      }
    }

    const mdBody = `# ${cleanTitle}\n\n` +
      `> 采集来源：移动端现场采集（${new Date(now).toLocaleString('zh-CN')}）\n\n` +
      (imageRel ? `![现场板书](/api/sync/capture/${captureId}/image)\n\n` : '') +
      (cleanNote || '（现场照片记录，可在桌面端或移动端补充笔记与提问）') + '\n';

    const mdPath = join(matDir, 'source.md');
    await writeFile(mdPath, mdBody, { mode: 0o600 });
    const sha256 = createHash('sha256').update(mdBody).digest('hex');
    const sections = [{
      section: `L1-L${mdBody.split('\n').length}`,
      headingPath: cleanTitle,
      level: 1,
      startLine: 1,
      endLine: mdBody.split('\n').length,
      text: mdBody
    }];
    const item = {
      id: materialId,
      name: `${cleanTitle}.md`,
      ext: '.md',
      kind: 'markdown',
      series: String(series || '移动现场采集').trim().slice(0, 120),
      sizeBytes: Buffer.byteLength(mdBody),
      sha256,
      sections,
      outline: [{ title: cleanTitle, section: sections[0].section, page: 1, level: 1 }]
    };

    const { chunks, outline } = buildMaterialIndex(item);
    const saved = this.store.saveMaterial({ ...item, outline }, chunks);
    saved.chunkCount = chunks.length;
    if (onMaterialSaved) onMaterialSaved(saved);

    this.stmt.insertCapture.run(captureId, learnerId, materialId, cleanTitle, cleanNote, imageRel, item.series, deviceId, now);

    return {
      captureId,
      materialId,
      title: cleanTitle,
      series: item.series,
      hasImage: Boolean(imageRel),
      imageUrl: imageRel ? `/api/sync/capture/${captureId}/image` : null,
      createdAt: now
    };
  }

  getCaptureImage(captureId) {
    const row = this.db.prepare('SELECT image_relpath FROM captured_notes WHERE id = ?').get(captureId);
    if (!row?.image_relpath) return null;
    return join(this.directory, row.image_relpath);
  }
}
