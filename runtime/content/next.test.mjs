import test from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../core/store.mjs'
import { journal } from '../core/events.mjs'
import { content } from './index.mjs'
import { perception } from '../perception/index.mjs'
import { createResolver } from './next.mjs'

let seq = 0
const meta = (key = `k${++seq}`) => ({
  key, actor: 'alice', device: 'dev-1', session: 'sess-1', occurred: 1700000000000 + seq
})

function setup(t, lexicon = []) {
  const store = openStore(':memory:', 'alice')
  const { append } = journal(store)
  const nodes = content(store, append)
  const perc = perception(store, append, nodes.read)
  const resolver = createResolver({ read: nodes.read, children: nodes.children, lexicon })
  t.after(() => store.close())
  return { store, nodes, perc, resolver }
}

test('resolveSelection expands fuzzy "准 BO" to "标准 BO" without mutating raw anchor, supports Chinese & custom lexicon', t => {
  const { nodes, resolver } = setup(t, ['拉格朗日乘子法'])
  const doc = nodes.add(meta(), { kind: 'document', body: { text: '贝叶斯优化' } })
  const text = '📖 标准 BO 使用代理模型，并可结合拉格朗日乘子法求解约束问题，均值 μ(x) 清晰可见。'
  const blk = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text } })

  // 1. User fuzzily highlights "准 BO" (missing "标")
  const start = text.indexOf('准 BO')
  const end = start + '准 BO'.length
  const rawSel = { ...blk, start, end, exact: '准 BO' }
  const resolved = resolver.resolveSelection(rawSel)

  // Raw selection MUST remain completely unchanged!
  assert.deepEqual(resolved.raw, rawSel)
  assert.ok(resolved.candidates.length >= 1)
  assert.equal(resolved.candidates[0].selection.exact, '标准 BO')
  assert.equal(
    text.slice(resolved.candidates[0].selection.start, resolved.candidates[0].selection.end),
    '标准 BO'
  )

  // 2. Custom lexicon term partially selected ("朗日乘子") -> expands to "拉格朗日乘子法"
  const cStart = text.indexOf('朗日乘子')
  const cEnd = cStart + '朗日乘子'.length
  const customRes = resolver.resolveSelection({ ...blk, start: cStart, end: cEnd, exact: '朗日乘子' })
  assert.equal(customRes.raw.exact, '朗日乘子')
  assert.ok(customRes.candidates.some(c => c.selection.exact === '拉格朗日乘子法'))

  // 3. Unclosed parenthesis "μ(x" -> offers "μ(x)"
  const pStart = text.indexOf('μ(x')
  const pRes = resolver.resolveSelection({ ...blk, start: pStart, end: pStart + 3, exact: 'μ(x' })
  assert.ok(pRes.candidates.some(c => c.selection.exact === 'μ(x)'))

  // 4. Reject selection splitting a UTF-16 surrogate pair (emoji 📖 is 2 code units: indices 0..2)
  assert.throws(
    () => resolver.resolveSelection({ ...blk, start: 1, end: 4, exact: text.slice(1, 4) }),
    { code: 'INVALID_SELECTION' }
  )
})

test('relocate handles prefix insertion, emoji surrogate offsets, repeated phrase disambiguation, ambiguity, deletion & old restore', t => {
  const { nodes, perc, resolver } = setup(t)
  const doc = nodes.add(meta(), { kind: 'document', body: { text: '优化教材' } })
  const v1Text = '📖 第一节：标准 BO 使用代理模型。第二节：在离散空间中，标准 BO 需要修改核函数。'
  const v1 = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: v1Text } })

  // Capture a real ask() snapshot on the SECOND "标准 BO" in v1
  const firstIdx = v1Text.indexOf('标准 BO')
  const secondIdx = v1Text.indexOf('标准 BO', firstIdx + 1)
  const { snapshot } = perc.ask(meta(), {
    workspace: 'reader',
    visible: [v1],
    selection: { ...v1, start: secondIdx, end: secondIdx + '标准 BO'.length, exact: '标准 BO' },
    question: '为什么离散空间里要改核函数？'
  })

  // v2: insert a long Chinese + emoji prefix before everything
  const prefixAdded = '🚀【修订版新增导语】本章系统讨论黑箱优化。'
  const v2 = nodes.revise(meta(), { ...v1, body: { text: prefixAdded + v1Text } })

  // Relocate SECOND "标准 BO" from v1 -> v2: disambiguated uniquely by surrounding context!
  const reloc2 = resolver.relocate({ ...v1, start: secondIdx, end: secondIdx + 5, exact: '标准 BO' }, v2.version)
  assert.equal(reloc2.status, 'exact')
  assert.equal(reloc2.candidates.length, 1)
  assert.equal(reloc2.candidates[0].version, 2)
  assert.equal(reloc2.candidates[0].start, secondIdx + prefixAdded.length)
  assert.equal(reloc2.candidates[0].exact, '标准 BO')
  assert.ok(reloc2.candidates[0].prefix.isWellFormed())
  assert.ok(reloc2.candidates[0].suffix.isWellFormed())

  // v3: duplicate identical contexts -> cannot disambiguate reliably -> returns 'ambiguous' with both candidates
  const v3 = nodes.revise(meta(), { ...v2, body: { text: '重写后：标准 BO 方案甲；重写后：标准 BO 方案乙。' } })
  const relocAmb = resolver.relocate({ ...v1, start: secondIdx, end: secondIdx + 5, exact: '标准 BO' }, v3.version)
  assert.equal(relocAmb.status, 'ambiguous')
  assert.equal(relocAmb.candidates.length, 2)
  assert.ok(relocAmb.candidates.every(c => c.version === 3 && c.exact === '标准 BO'))

  // v4: "标准 BO" is deleted completely -> returns 'missing' with empty candidates
  const v4 = nodes.revise(meta(), { ...v3, body: { text: '本段已改为纯文字导论，不再讨论具体算法名称。' } })
  const relocMissing = resolver.relocate({ ...v1, start: secondIdx, end: secondIdx + 5, exact: '标准 BO' }, v4.version)
  assert.equal(relocMissing.status, 'missing')
  assert.deepEqual(relocMissing.candidates, [])

  // Old v1 snapshot MUST still restore original text and exact selection intact even after v4!
  const restored = perc.restore(snapshot)
  assert.equal(restored.visible[0].version, 1)
  assert.equal(restored.visible[0].body.text, v1Text)
  assert.equal(restored.selection.exact, '标准 BO')
  assert.equal(restored.selection.start, secondIdx)

  // Relocating from v1 to v1 returns exact same coordinates
  const sameVer = resolver.relocate(restored.selection, 1)
  assert.equal(sameVer.status, 'exact')
  assert.equal(sameVer.candidates[0].start, secondIdx)
})

test('relocate handles unique occurrence shifted by prefix insertion cleanly', t => {
  const { nodes, resolver } = setup(t)
  const doc = nodes.add(meta(), { kind: 'document', body: { text: '自控讲义' } })
  const v1 = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: '附加开环零点会改变根轨迹形状。' } })
  const v2 = nodes.revise(meta(), { ...v1, body: { text: '【例 4-17】在原三阶系统中，附加开环零点会改变根轨迹形状并影响稳定范围。' } })

  const start = '附加'.length
  const end = start + '开环零点'.length
  const res = resolver.relocate({ ...v1, start, end, exact: '开环零点' }, v2.version)
  assert.equal(res.status, 'exact')
  assert.equal(res.candidates.length, 1)
  assert.equal(res.candidates[0].version, 2)
  assert.equal(
    nodes.read(v2).body.text.slice(res.candidates[0].start, res.candidates[0].end),
    '开环零点'
  )
})
