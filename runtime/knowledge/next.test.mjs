import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openStore } from '../core/store.mjs'
import { journal } from '../core/events.mjs'
import { content } from '../content/index.mjs'
import { knowledge } from './index.mjs'
import { createRetrieval } from './next.mjs'

let seq = 0
const meta = (key = `k${++seq}`, occurred = 1700000000000 + seq) => ({
  key, actor: 'alice', device: 'dev-1', session: 'sess-1', occurred
})

function setup(t, path = ':memory:') {
  const store = openStore(path, 'alice')
  const { append, events, project } = journal(store)
  const nodes = content(store, append)
  const graph = knowledge(store, append)
  const retrieval = createRetrieval({ store, project, read: nodes.read, links: graph.links })
  t.after(() => { try { store.close() } catch {} })
  return { store, append, events, project, nodes, graph, retrieval }
}

test('Chinese short words, exact BO boundaries, surrogate-safe excerpts and stable ranking', t => {
  const { nodes, retrieval } = setup(t)
  const doc = nodes.add(meta(), { kind: 'document', body: { text: '最优化讲义' } })
  const bExact = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: '📖 标准 BO 使用代理模型来拟合未知黑箱目标函数。' } })
  const bCompact = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: '本文实验采用标准BO与高斯过程回归。' } })
  const bNoise = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: 'This paragraph is about a robot inside a wooden box.' } })
  const bEntropy = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: '信息熵衡量随机变量的不确定性。' } })

  assert.equal(retrieval.advance(), 5)
  assert.equal(retrieval.advance(), 0)

  // Exact BO boundary: hits bExact and bCompact, NEVER false-matches "about"/"robot"/"box".
  const boHits = retrieval.search({ query: 'BO', limit: 10 })
  assert.deepEqual(new Set(boHits.map(h => h.ref.id)), new Set([bExact.id, bCompact.id]))
  assert.ok(!boHits.some(h => h.ref.id === bNoise.id), 'BO must not match substrings inside about/robot/box')
  for (const hit of boHits) {
    assert.equal(hit.ref.version, 1)
    assert.equal(hit.reason.kind, 'match')
    assert.ok(hit.excerpt.isWellFormed())
  }

  // Case-insensitive + Chinese short phrase "标准 bo"
  const stdBo = retrieval.search({ query: '标准 bo', limit: 10 })
  assert.equal(stdBo.length, 2)
  assert.ok(stdBo.every(h => h.reason.kind === 'match'))

  // Chinese short phrase "代理模型"
  const surrogate = retrieval.search({ query: '代理模型', limit: 5 })
  assert.equal(surrogate.length, 1)
  assert.equal(surrogate[0].ref.id, bExact.id)
  assert.match(surrogate[0].excerpt, /代理模型/)

  // Single Chinese character short query "熵"
  const singleHan = retrieval.search({ query: '熵', limit: 5 })
  assert.equal(singleHan.length, 1)
  assert.equal(singleHan[0].ref.id, bEntropy.id)

  // Deterministic stable ordering across repeated identical queries
  const run1 = retrieval.search({ query: 'BO', limit: 10 }).map(h => h.ref.id)
  const run2 = retrieval.search({ query: 'BO', limit: 10 }).map(h => h.ref.id)
  assert.deepEqual(run1, run2)
})

test('one-hop knowledge-edge expansion distinguishes match vs related, deduplicates and stops at hop 1', t => {
  const { store, nodes, graph, retrieval } = setup(t)
  const doc = nodes.add(meta(), { kind: 'document', body: { text: '贝叶斯优化笔记' } })
  const paperBlock = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: '标准 BO 使用代理模型。' } })
  const concept = nodes.add(meta(), { kind: 'concept', body: { text: 'Bayesian Optimization（贝叶斯优化）' } })
  const defBlock = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: '代理模型常用高斯过程回归，给出均值 μ(x) 与置信区间。' } })
  const twoHopBlock = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: '两跳之外的远房延伸：核函数超参似然最大化。' } })

  // Evidence object for relations (valid object id in core objects table)
  const evId = store.atomic(() => store.create('anchor'))
  store.atomic(() => {
    store.run('INSERT INTO anchors VALUES (?,?,?,?)', evId, paperBlock.id, paperBlock.version,
      JSON.stringify({ type: 'text', start: 3, end: 5, exact: 'BO', prefix: '标准 ', suffix: ' 使用' }))
  })

  // paperBlock --mentions--> concept <--defines-- defBlock <--related_to-- twoHopBlock
  graph.link(meta(), { source: paperBlock.id, predicate: 'mentions', target: concept.id, evidence: evId })
  graph.link(meta(), { source: defBlock.id, predicate: 'defines', target: concept.id, evidence: evId })
  graph.link(meta(), { source: twoHopBlock.id, predicate: 'related_to', target: defBlock.id, evidence: evId })

  // Advance all created nodes & relation events
  while (retrieval.advance(3) > 0) {}

  // Query "标准 BO": paperBlock is direct match; concept is 1-hop related; defBlock (2 hops from paperBlock) is NOT included.
  const hits1 = retrieval.search({ query: '标准 BO', limit: 10 })
  assert.equal(hits1.length, 2)
  assert.equal(hits1[0].ref.id, paperBlock.id)
  assert.equal(hits1[0].reason.kind, 'match')

  assert.equal(hits1[1].ref.id, concept.id)
  assert.equal(hits1[1].reason.kind, 'related')
  assert.deepEqual(hits1[1].reason.via, paperBlock)
  assert.equal(hits1[1].reason.edge.predicate, 'mentions')
  assert.equal(hits1[1].reason.edge.evidence, evId)

  // Query "Bayesian Optimization": concept is direct match; BOTH paperBlock & defBlock are 1-hop related;
  // defines edge (defBlock) outranks mentions edge (paperBlock); twoHopBlock (2 hops away) is excluded.
  const hits2 = retrieval.search({ query: 'Bayesian Optimization', limit: 10 })
  assert.equal(hits2[0].ref.id, concept.id)
  assert.equal(hits2[0].reason.kind, 'match')
  assert.equal(hits2[1].ref.id, defBlock.id)
  assert.equal(hits2[1].reason.kind, 'related')
  assert.equal(hits2[1].reason.edge.predicate, 'defines')
  assert.equal(hits2[2].ref.id, paperBlock.id)
  assert.equal(hits2[2].reason.kind, 'related')
  assert.ok(!hits2.some(h => h.ref.id === twoHopBlock.id), 'Must strictly stop at 1 hop')

  // Deduplication: if a node is BOTH directly matched and linked to another direct hit, keep it ONCE as match.
  const hitsBoth = retrieval.search({ query: '代理模型', limit: 10 })
  const ids = hitsBoth.map(h => h.ref.id)
  assert.equal(ids.length, new Set(ids).size, 'Results must be strictly deduplicated')
  const directIds = hitsBoth.filter(h => h.reason.kind === 'match').map(h => h.ref.id)
  assert.deepEqual(new Set(directIds), new Set([paperBlock.id, defBlock.id]))
  const related = hitsBoth.filter(h => h.reason.kind === 'related')
  assert.ok(related.some(h => h.ref.id === concept.id))
  assert.ok(related.some(h => h.ref.id === twoHopBlock.id))
})

test('revised node removes stale terms and updates returned fixed Ref version', t => {
  const { nodes, retrieval } = setup(t)
  const doc = nodes.add(meta(), { kind: 'document', body: { text: '信号与系统' } })
  const blk = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: '这里先介绍拉普拉斯变换的收敛域。' } })
  retrieval.advance()

  const before = retrieval.search({ query: '拉普拉斯', limit: 5 })
  assert.equal(before.length, 1)
  assert.deepEqual(before[0].ref, { id: blk.id, version: 1 })

  // Revise block to replace "拉普拉斯" with "傅里叶"
  const v2 = nodes.revise(meta(), { ...blk, body: { text: '改写后这里讨论傅里叶级数的频谱对称性。' } })
  assert.equal(v2.version, 2)

  // Before advance(), projection still reflects v1 cleanly.
  assert.equal(retrieval.search({ query: '拉普拉斯', limit: 5 })[0].ref.version, 1)
  assert.equal(retrieval.search({ query: '傅里叶', limit: 5 }).length, 0)

  // After advance(), stale term "拉普拉斯" is gone and "傅里叶" returns fixed Ref v2.
  assert.equal(retrieval.advance(), 1)
  assert.equal(retrieval.search({ query: '拉普拉斯', limit: 5 }).length, 0)
  const after = retrieval.search({ query: '傅里叶', limit: 5 })
  assert.equal(after.length, 1)
  assert.deepEqual(after[0].ref, { id: blk.id, version: 2 })
})

test('empty queries, punctuation, special FTS/SQL characters and input validation', t => {
  const { nodes, retrieval } = setup(t)
  const doc = nodes.add(meta(), { kind: 'document', body: { text: '编程与数学' } })
  const b1 = nodes.add(meta(), { kind: 'block', parent: doc.id, body: { text: 'C++ 模板与标准 BO 均值 μ(x) 示例' } })
  retrieval.advance()

  // Empty / whitespace / punctuation-only queries return [] cleanly
  for (const q of ['', '   ', '\n\t', '，。？！；：（）[]{}—…', '***^^^---']) {
    assert.deepEqual(retrieval.search({ query: q }), [])
  }

  // Special characters & SQL/FTS operators never throw and still match relevant tokens
  for (const q of [
    '"BO" AND (OR NOT) * ^ : - + ~ \' \\ / % _',
    '「标准 BO」？！',
    'C++',
    'μ(x)',
    "'; DROP TABLE search_docs; -- BO"
  ]) {
    const res = retrieval.search({ query: q, limit: 5 })
    assert.ok(res.some(h => h.ref.id === b1.id), `Expected query ${q} to safely match b1`)
  }

  // Invalid inputs throw INVALID_INPUT
  assert.throws(() => retrieval.search({ query: 123 }), { code: 'INVALID_INPUT' })
  assert.throws(() => retrieval.search({ query: 'BO', limit: 0 }), { code: 'INVALID_INPUT' })
  assert.throws(() => retrieval.search({ query: 'BO', limit: 101 }), { code: 'INVALID_INPUT' })
})

test('idempotent repeated projection, batched advance, rollback recovery and persistence across reopen', t => {
  const dir = mkdtempSync(join(tmpdir(), 'kf-search-'))
  const dbPath = join(dir, 'learner.sqlite')
  let b1Id, b2Id

  try {
    {
      const store = openStore(dbPath, 'alice')
      try {
        const { append, project } = journal(store)
        const nodes = content(store, append)
        const graph = knowledge(store, append)
        const retrieval = createRetrieval({ store, project, read: nodes.read, links: graph.links })

        const doc = nodes.add(meta('d1'), { kind: 'document', body: { text: '持久测试教材' } })
        const b1 = nodes.add(meta('b1'), { kind: 'block', parent: doc.id, body: { text: '第一段讲零点对稳定性的影响。' } })
        const b2 = nodes.add(meta('b2'), { kind: 'block', parent: doc.id, body: { text: '第二段讲极点分布与阻尼比。' } })
        b1Id = b1.id
        b2Id = b2.id

        // Batched advance(1): only indexes doc + b1, stops before b2
        assert.equal(retrieval.advance(1), 1)
        assert.equal(retrieval.advance(1), 1)
        assert.equal(retrieval.search({ query: '零点' }).length, 1)
        assert.equal(retrieval.search({ query: '阻尼比' }).length, 0)

        // Simulated failure mid-projection rolls back index writes and cursor together
        const broken = createRetrieval({
          store, project, links: graph.links,
          read: () => { throw new Error('boom') }
        })
        assert.throws(() => broken.advance(10), /boom/)
        assert.equal(retrieval.search({ query: '阻尼比' }).length, 0)
      } finally {
        store.close()
      }
    }

    // Reopen persistent SQLite database: schema extension digest passes & interrupted indexing resumes!
    {
      const store = openStore(dbPath, 'alice')
      try {
        const { append, project } = journal(store)
        const nodes = content(store, append)
        const graph = knowledge(store, append)
        const retrieval = createRetrieval({ store, project, read: nodes.read, links: graph.links })

        assert.equal(retrieval.search({ query: '零点' })[0].ref.id, b1Id)
        assert.equal(retrieval.advance(10), 1)
        assert.equal(retrieval.advance(10), 0)
        assert.equal(retrieval.advance(10), 0)

        const hits = retrieval.search({ query: '阻尼比' })
        assert.equal(hits.length, 1)
        assert.equal(hits[0].ref.id, b2Id)
      } finally {
        store.close()
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
