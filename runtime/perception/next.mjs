// Learning activity recorder and evidence projection for runtime/perception.
// Supports branch.opened, hint.requested, and attempt.submitted with strict
// payload validation, idempotent command receipts, independent cursor projection,
// and clear separation of contact, hints, assisted attempts, and independent attempts.
// Does NOT compute or output mastery rates; does NOT modify existing ask().
import { check, encode, required } from '../core/store.mjs'

const CONSUMER = 'perception.activity.v1'
const SUPPORTED_TYPES = new Set(['branch.opened', 'hint.requested', 'attempt.submitted'])
const BRANCH_MODES = new Set(['inline', 'split', 'full'])
const HINT_SCOPES = new Set(['selection', 'step', 'concept', 'question'])
const ATTEMPT_OUTCOMES = new Set(['correct', 'incorrect', 'partial', 'ungraded'])

export const ACTIVITY_SAMPLES = Object.freeze({
  'branch.opened': Object.freeze({
    type: 'branch.opened',
    workspace: 'reader:bo-paper',
    payload: Object.freeze({
      topic: '高斯过程回归代理模型',
      mode: 'split',
      reason: '从标准 BO 深入补齐代理模型均值与置信区间'
    })
  }),
  'hint.requested': Object.freeze({
    type: 'hint.requested',
    workspace: 'reader:bo-paper',
    payload: Object.freeze({
      level: 1,
      scope: 'step',
      prompt: '只提示如何写出采集函数 EI 的期望分解，不直接给结果'
    })
  }),
  'attempt.submitted': Object.freeze({
    type: 'attempt.submitted',
    workspace: 'reader:bo-paper',
    payload: Object.freeze({
      prompt: '解释标准 BO 中代理模型与采集函数各自承担什么角色',
      response: '代理模型拟合黑箱目标函数的后验分布，采集函数据此平衡探索与利用并选出下一个采样点。',
      outcome: 'correct',
      independent: true,
      hintsUsed: 0
    })
  })
})

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
}

function validateFixedRef(ref, read) {
  check(isPlainObject(ref), 'INVALID_INPUT')
  required(ref.id)
  check(Number.isSafeInteger(ref.version) && ref.version > 0, 'INVALID_INPUT')
  read({ id: ref.id, version: ref.version })
  return { id: ref.id, version: ref.version }
}

function optionalString(value, maxLen = 4000) {
  if (value === undefined) return undefined
  check(typeof value === 'string' && value.length <= maxLen, 'INVALID_INPUT')
  return value
}

function validatePayload(type, payload, read) {
  check(isPlainObject(payload), 'INVALID_PAYLOAD')

  if (type === 'branch.opened') {
    const allowed = new Set(['topic', 'from', 'mode', 'reason'])
    for (const k of Object.keys(payload)) check(allowed.has(k), 'INVALID_PAYLOAD')
    const topic = required(payload.topic)
    const out = { topic }
    if (payload.from !== undefined) out.from = validateFixedRef(payload.from, read)
    if (payload.mode !== undefined) {
      check(BRANCH_MODES.has(payload.mode), 'INVALID_PAYLOAD')
      out.mode = payload.mode
    }
    const reason = optionalString(payload.reason, 1000)
    if (reason !== undefined) out.reason = reason
    return out
  }

  if (type === 'hint.requested') {
    const allowed = new Set(['level', 'scope', 'prompt', 'anchor'])
    for (const k of Object.keys(payload)) check(allowed.has(k), 'INVALID_PAYLOAD')
    check(Number.isInteger(payload.level) && payload.level >= 1 && payload.level <= 5, 'INVALID_PAYLOAD')
    check(HINT_SCOPES.has(payload.scope), 'INVALID_PAYLOAD')
    const out = { level: payload.level, scope: payload.scope }
    const prompt = optionalString(payload.prompt, 2000)
    if (prompt !== undefined) out.prompt = prompt
    if (payload.anchor !== undefined) out.anchor = required(payload.anchor)
    return out
  }

  if (type === 'attempt.submitted') {
    const allowed = new Set(['prompt', 'response', 'outcome', 'independent', 'hintsUsed', 'anchor', 'note'])
    for (const k of Object.keys(payload)) check(allowed.has(k), 'INVALID_PAYLOAD')
    const prompt = required(payload.prompt)
    const response = required(payload.response)
    check(ATTEMPT_OUTCOMES.has(payload.outcome), 'INVALID_PAYLOAD')
    check(typeof payload.independent === 'boolean', 'INVALID_PAYLOAD')
    const hintsUsed = payload.hintsUsed === undefined ? 0 : payload.hintsUsed
    check(Number.isSafeInteger(hintsUsed) && hintsUsed >= 0 && hintsUsed <= 100, 'INVALID_PAYLOAD')
    // Using hints contradicts claiming an independent attempt.
    check(!(payload.independent && hintsUsed > 0), 'INVALID_PAYLOAD')
    const out = { prompt, response, outcome: payload.outcome, independent: payload.independent, hintsUsed }
    if (payload.anchor !== undefined) out.anchor = required(payload.anchor)
    const note = optionalString(payload.note, 2000)
    if (note !== undefined) out.note = note
    return out
  }

  check(false, 'UNSUPPORTED_ACTIVITY_TYPE')
}

function classify(type, payload) {
  if (type === 'branch.opened') return 'contact'
  if (type === 'hint.requested') return 'hint'
  if (type === 'attempt.submitted') {
    return (payload.independent === true && (payload.hintsUsed ?? 0) === 0)
      ? 'independent_attempt'
      : 'assisted_attempt'
  }
  return null
}

function hydrateRecord(row) {
  return {
    event: row.event,
    seq: row.seq,
    target: { id: row.node, version: row.version },
    type: row.type,
    category: row.category,
    workspace: row.workspace,
    actor: row.actor,
    device: row.device,
    session: row.session,
    occurred: row.occurred,
    payload: JSON.parse(row.payload)
  }
}

export function createActivity({ store, append, project, read }) {
  check(store && typeof store.get === 'function' && typeof store.all === 'function' &&
    typeof store.run === 'function' && typeof store.command === 'function' &&
    typeof store.atomic === 'function', 'INVALID_INPUT')
  check(typeof append === 'function' && typeof project === 'function' && typeof read === 'function', 'INVALID_INPUT')

  const { all, run, command, atomic } = store

  function record(meta, input) {
    check(isPlainObject(input), 'INVALID_INPUT')
    const { type, target, workspace, payload } = input
    check(SUPPORTED_TYPES.has(type), 'UNSUPPORTED_ACTIVITY_TYPE')
    required(workspace)

    return command('activity.record', meta, input, () => {
      const fixedTarget = validateFixedRef(target, read)
      const cleanPayload = validatePayload(type, payload, read)
      const event = append(meta, type, [fixedTarget], { workspace, data: cleanPayload })
      return { event, type, target: fixedTarget }
    })
  }

  function advance(limit = 100) {
    return atomic(() => project(CONSUMER, event => {
      if (!SUPPORTED_TYPES.has(event.type)) return
      const target = event.targets?.[0]
      if (!target?.id || !Number.isSafeInteger(target.version) || target.version <= 0) return
      const envelope = event.payload
      const workspace = typeof envelope?.workspace === 'string' ? envelope.workspace : ''
      const data = isPlainObject(envelope?.data) ? envelope.data : {}
      const category = classify(event.type, data)
      if (!category) return

      run(`INSERT INTO act_evidence
        (event, seq, node, version, type, category, workspace, actor, device, session, occurred, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(event) DO NOTHING`,
        event.id, event.seq, target.id, target.version, event.type, category,
        workspace, event.actor, event.device, event.session, event.occurred, encode(data))
    }, limit))
  }

  function evidence(id) {
    const nodeId = required(id)
    // Order by device occurred timestamp, breaking ties deterministically by commit seq.
    const rows = all(`SELECT * FROM act_evidence
      WHERE node=? ORDER BY occurred ASC, seq ASC`, nodeId)
    const timeline = rows.map(hydrateRecord)

    const versions = [...new Set(timeline.map(r => r.target.version))].sort((a, b) => a - b)
    const contacts = timeline.filter(r => r.category === 'contact')
    const hints = timeline.filter(r => r.category === 'hint')
    const independent = timeline.filter(r => r.category === 'independent_attempt')
    const assisted = timeline.filter(r => r.category === 'assisted_attempt')

    return {
      target: nodeId,
      versions,
      counts: {
        contact: contacts.length,
        hint: hints.length,
        assistedAttempt: assisted.length,
        independentAttempt: independent.length
      },
      contacts,
      hints,
      attempts: {
        independent,
        assisted
      },
      timeline
    }
  }

  return Object.freeze({ record, advance, evidence })
}
