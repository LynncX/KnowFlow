import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openStore } from '../core/store.mjs'
import { journal } from '../core/events.mjs'
import { content } from '../content/index.mjs'
import { perception, exposureIndex } from './index.mjs'
import { ACTIVITY_SAMPLES, createActivity } from './next.mjs'

let seq = 0
const meta = (key = `k${++seq}`, { occurred = 1700000000000 + seq * 1000, device = 'desktop-1', session = 'sess-1' } = {}) => ({
  key, actor: 'alice', device, session, occurred
})

function setup(t, path = ':memory:') {
  const store = openStore(path, 'alice')
  const { append, events, project } = journal(store)
  const nodes = content(store, append)
  const basePerception = perception(store, append, nodes.read)
  const exposures = exposureIndex(store, project)
  const activity = createActivity({ store, append, project, read: nodes.read })
  t.after(() => { try { store.close() } catch {} })
  return { store, append, events, project, nodes, basePerception, exposures, activity }
}

test('record and project contact, hint, assisted and independent attempts without outputting mastery rate', t => {
  const { nodes, activity } = setup(t)
  const doc = nodes.add(meta(), { kind: 'document', body: { text: '贝叶斯优化论文' } })
  const block = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: '标准 BO 使用代理模型与采集函数。' } })
  const side = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: '高斯过程回归给出均值 μ(x) 与方差。' } })

  // 1. Contact: branch.opened (using ACTIVITY_SAMPLES)
  const rBranch = activity.record(meta('b1', { occurred: 1000 }), {
    ...ACTIVITY_SAMPLES['branch.opened'],
    target: side,
    payload: { ...ACTIVITY_SAMPLES['branch.opened'].payload, from: block }
  })
  assert.equal(rBranch.type, 'branch.opened')
  assert.deepEqual(rBranch.target, side)

  // 2. Hint: hint.requested
  const rHint = activity.record(meta('h1', { occurred: 2000 }), {
    ...ACTIVITY_SAMPLES['hint.requested'],
    target: side
  })
  assert.equal(rHint.type, 'hint.requested')

  // 3. Assisted attempt (independent: false, hintsUsed: 1)
  activity.record(meta('a1', { occurred: 3000 }), {
    type: 'attempt.submitted',
    target: side,
    workspace: 'reader:bo-paper',
    payload: {
      prompt: '写出高斯过程后验方差的直观含义',
      response: '在已观测点附近方差小，在远离采样点处方差大。',
      outcome: 'correct',
      independent: false,
      hintsUsed: 1
    }
  })

  // 4. Independent attempt (using ACTIVITY_SAMPLES)
  activity.record(meta('a2', { occurred: 4000 }), {
    ...ACTIVITY_SAMPLES['attempt.submitted'],
    target: side
  })

  // Advance projection cursor until caught up
  assert.ok(activity.advance() > 0)
  assert.equal(activity.advance(), 0)

  const ev = activity.evidence(side.id)
  assert.equal(ev.target, side.id)
  assert.deepEqual(ev.versions, [1])
  assert.deepEqual(ev.counts, {
    contact: 1,
    hint: 1,
    assistedAttempt: 1,
    independentAttempt: 1
  })
  assert.equal(ev.contacts[0].event, rBranch.event)
  assert.equal(ev.hints[0].event, rHint.event)
  assert.equal(ev.attempts.assisted.length, 1)
  assert.equal(ev.attempts.independent.length, 1)
  assert.equal(ev.timeline.length, 4)

  // Explicitly ensure no mastery rate / score is computed or leaked
  assert.equal('mastery' in ev, false)
  assert.equal('masteryRate' in ev, false)
  assert.equal('masteryScore' in ev, false)
})

test('strict payload, target Ref and contradiction validation leave no partial writes', t => {
  const { nodes, events, activity } = setup(t)
  const doc = nodes.add(meta(), { kind: 'document', body: { text: '教材' } })
  const block = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: '正文' } })
  const beforeCount = events().length

  const badCases = [
    // Unsupported event type
    { type: 'mastery.updated', target: block, workspace: 'w', payload: {} },
    // Missing fixed version / non-existent target version
    { type: 'branch.opened', target: { id: block.id }, workspace: 'w', payload: { topic: 'GP' } },
    { type: 'branch.opened', target: { id: block.id, version: 99 }, workspace: 'w', payload: { topic: 'GP' } },
    // Invalid branch.opened payload
    { type: 'branch.opened', target: block, workspace: 'w', payload: { topic: '' } },
    { type: 'branch.opened', target: block, workspace: 'w', payload: { topic: 'GP', mode: 'popup' } },
    { type: 'branch.opened', target: block, workspace: 'w', payload: { topic: 'GP', extraField: 1 } },
    // Invalid hint.requested payload
    { type: 'hint.requested', target: block, workspace: 'w', payload: { level: 0, scope: 'step' } },
    { type: 'hint.requested', target: block, workspace: 'w', payload: { level: 6, scope: 'step' } },
    { type: 'hint.requested', target: block, workspace: 'w', payload: { level: 1, scope: 'unknown' } },
    // Invalid attempt.submitted payload & contradiction (independent: true with hintsUsed > 0)
    { type: 'attempt.submitted', target: block, workspace: 'w', payload: { prompt: '', response: 'x', outcome: 'correct', independent: true } },
    { type: 'attempt.submitted', target: block, workspace: 'w', payload: { prompt: 'q', response: 'a', outcome: 'passed', independent: true } },
    { type: 'attempt.submitted', target: block, workspace: 'w', payload: { prompt: 'q', response: 'a', outcome: 'correct', independent: true, hintsUsed: 2 } }
  ]

  for (let i = 0; i < badCases.length; i++) {
    assert.throws(() => activity.record(meta(`bad-${i}`), badCases[i]))
  }
  assert.equal(events().length, beforeCount, 'Failed validations must not append any events')
})

test('out-of-order device timestamps, duplicate upload idempotency and cross-version target evidence', t => {
  const { nodes, activity } = setup(t)
  const doc = nodes.add(meta(), { kind: 'document', body: { text: '自动控制原理' } })
  const v1 = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: 'v1：开环零点可以改变根轨迹形状。' } })
  const v2 = nodes.revise(meta(), { ...v1, body: { text: 'v2：附加左半平面开环零点可能扩大也可能缩小稳定增益范围。' } })

  // Later timestamp on desktop (T=5000) arrives BEFORE earlier offline mobile timestamp (T=1000)
  const desktopInput = {
    type: 'attempt.submitted',
    target: v2,
    workspace: 'desktop:reader',
    payload: {
      prompt: '加左半平面零点是否必然扩大稳定范围？',
      response: '不一定，三阶系统在特定位置会提前失稳。',
      outcome: 'correct',
      independent: true,
      hintsUsed: 0
    }
  }
  const rDesktop = activity.record(meta('dup-key', { occurred: 5000, device: 'desktop' }), desktopInput)

  // Duplicate upload with identical key & input returns exact same receipt without double recording
  const rRetry = activity.record(meta('dup-key', { occurred: 5000, device: 'desktop' }), desktopInput)
  assert.deepEqual(rRetry, rDesktop)

  // Reusing same key with modified payload fails with KEY_REUSED
  assert.throws(
    () => activity.record(meta('dup-key', { occurred: 5000, device: 'desktop' }), { ...desktopInput, workspace: 'other' }),
    { code: 'KEY_REUSED' }
  )

  // Offline mobile event created earlier (T=1000) on older v1 arrives later
  const rMobileOld = activity.record(meta('mobile-old', { occurred: 1000, device: 'android-oppo' }), {
    type: 'hint.requested',
    target: v1,
    workspace: 'mobile:commute',
    payload: { level: 2, scope: 'concept', prompt: '提示一下根轨迹渐近线怎么变' }
  })

  // Middle timestamp (T=3000) on v1 arrives last
  const rMobileMid = activity.record(meta('mobile-mid', { occurred: 3000, device: 'android-oppo' }), {
    type: 'branch.opened',
    target: v1,
    workspace: 'mobile:commute',
    payload: { topic: '三阶系统反例实验', mode: 'inline' }
  })

  activity.advance()
  const ev = activity.evidence(v1.id)

  // Both v1 and v2 are tracked cleanly on the same stable node ID
  assert.deepEqual(ev.versions, [1, 2])
  assert.equal(ev.timeline.length, 3)

  // Timeline reflects true device occurred order (1000 -> 3000 -> 5000), while preserving commit seq order!
  assert.deepEqual(ev.timeline.map(r => r.event), [rMobileOld.event, rMobileMid.event, rDesktop.event])
  assert.deepEqual(ev.timeline.map(r => r.target.version), [1, 1, 2])
  assert.ok(ev.timeline[0].seq > ev.timeline[2].seq, 'Commit seq retains actual arrival order')
})

test('independent cursor coexists with ask/exposures, recovers from failure and persists across reopen', t => {
  const dir = mkdtempSync(join(tmpdir(), 'kf-act-'))
  const dbPath = join(dir, 'learner.sqlite')
  let blockId

  try {
    {
      const store = openStore(dbPath, 'alice')
      try {
        const { append, project } = journal(store)
        const nodes = content(store, append)
        const basePerception = perception(store, append, nodes.read)
        const exposures = exposureIndex(store, project)
        const activity = createActivity({ store, append, project, read: nodes.read })

        const doc = nodes.add(meta('d1'), { kind: 'document', body: { text: '持久化验证' } })
        const blk = nodes.add(meta('b1'), { kind: 'block', parent: doc.id, body: { text: '标准 BO 代理模型' } })
        blockId = blk.id

        // Existing ask() + visible.v1 cursor work completely untouched alongside perception.activity.v1
        basePerception.ask(meta('ask1'), {
          workspace: 'w',
          visible: [blk],
          selection: { ...blk, start: 3, end: 5, exact: 'BO' },
          question: 'BO 是什么？'
        })
        activity.record(meta('act1', { occurred: 100 }), {
          ...ACTIVITY_SAMPLES['branch.opened'],
          target: blk
        })
        activity.record(meta('act2', { occurred: 200 }), {
          ...ACTIVITY_SAMPLES['attempt.submitted'],
          target: blk
        })

        // Advance visible.v1 independently: must not advance perception.activity.v1
        assert.ok(exposures.advance() > 0)
        assert.equal(exposures.exposures(blk.id).length, 1)
        assert.equal(activity.evidence(blk.id).timeline.length, 0)

        // Simulate failure during projection -> rollback leaves cursor & act_evidence untouched
        const flakyStore = {
          ...store,
          run(sql, ...args) {
            if (sql.includes('INSERT INTO act_evidence')) throw new Error('disk-glitch')
            return store.run(sql, ...args)
          }
        }
        const flaky = createActivity({ store: flakyStore, append, project, read: nodes.read })
        assert.throws(() => flaky.advance(10), /disk-glitch/)
        assert.equal(activity.evidence(blk.id).timeline.length, 0)

        // Batched recovery advance(4) processes up to act1; reopen will pick up remaining event
        assert.equal(activity.advance(4), 4)
        assert.equal(activity.evidence(blk.id).counts.contact, 1)
        assert.equal(activity.evidence(blk.id).counts.independentAttempt, 0)
      } finally {
        store.close()
      }
    }

    // Reopen persistent DB and finish projection
    {
      const store = openStore(dbPath, 'alice')
      try {
        const { append, project } = journal(store)
        const nodes = content(store, append)
        const activity = createActivity({ store, append, project, read: nodes.read })

        assert.equal(activity.advance(10), 1)
        assert.equal(activity.advance(10), 0)
        const ev = activity.evidence(blockId)
        assert.equal(ev.counts.contact, 1)
        assert.equal(ev.counts.independentAttempt, 1)
      } finally {
        store.close()
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
