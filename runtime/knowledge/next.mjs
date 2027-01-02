// Retrieval projection and one-hop knowledge-edge expansion for runtime/knowledge.
// Depends only on injected store, project, read, and links interfaces.
import { check } from '../core/store.mjs'

const CONSUMER = 'knowledge.search.v1'
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
const SOFT_STOP = new Set(['的', '了', '在', '是', '和', '与', '及', '或', '把', '被', '这', '那', '吗', '呢', '啊', '呀'])

const PREDICATE_WEIGHT = {
  defines: 0.85,
  defined_by: 0.85,
  explains: 0.82,
  derives_from: 0.8,
  example_of: 0.78,
  contrasts_with: 0.75,
  prerequisite_of: 0.75,
  mentions: 0.65,
  references: 0.65,
  related_to: 0.6
}

const isHan = str => /\p{Script=Han}/u.test(str)
const isAsciiWord = str => /^[a-z0-9_+#]+$/i.test(str)
const compactCompare = str => str.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

function safeSliceByCodePoints(text, startIdx, maxCodePoints) {
  const chars = [...text]
  // Map UTF-16 index to code-point index without splitting surrogate pairs.
  let cpStart = 0
  let u16 = 0
  while (cpStart < chars.length && u16 < startIdx) {
    u16 += chars[cpStart].length
    cpStart++
  }
  const begin = Math.max(0, cpStart - Math.floor(maxCodePoints * 0.3))
  const end = Math.min(chars.length, begin + maxCodePoints)
  const slice = chars.slice(begin, end).join('').toWellFormed()
  return (begin > 0 ? '…' : '') + slice + (end < chars.length ? '…' : '')
}

function makeExcerpt(text, pos = 0, maxLen = 120) {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const chars = [...clean]
  if (chars.length <= maxLen) return clean.toWellFormed()
  return safeSliceByCodePoints(clean, Math.max(0, pos), maxLen)
}

function tokenizeDocument(rawText) {
  const text = rawText.normalize('NFKC')
  const entries = new Map() // `${kind}\0${term}` -> { term, kind, tf, firstPos }
  let wordCount = 0

  const add = (term, kind, pos) => {
    const norm = term.toLowerCase()
    if (!norm) return
    const key = kind + '\0' + norm
    const prev = entries.get(key)
    if (prev) {
      prev.tf += 1
      if (pos < prev.firstPos) prev.firstPos = pos
    } else {
      entries.set(key, { term: norm, kind, tf: 1, firstPos: pos })
    }
    if (kind === 'word') wordCount += 1
  }

  // 1. Word segmentation via ICU zh-CN segmenter (handles Chinese words & space-delimited tokens).
  for (const { segment, index, isWordLike } of segmenter.segment(text)) {
    if (!isWordLike) continue
    if (isHan(segment)) {
      for (const m of segment.matchAll(/\p{Script=Han}+/gu)) {
        add(m[0], 'word', index + m.index)
      }
      for (const m of segment.matchAll(/[A-Za-z0-9_]+/g)) {
        add(m[0], 'word', index + m.index)
      }
    } else {
      const lower = segment.toLowerCase()
      if (/[\p{L}\p{N}]/u.test(lower)) add(lower, 'word', index)
    }
  }

  // 2. Strict ASCII identifier boundaries for mixed Chinese+ASCII text (e.g. "标准BO", "准BO"),
  // while never matching substrings inside longer ASCII words (e.g. "about" will NOT emit "bo").
  for (const m of text.matchAll(/(?<![A-Za-z0-9_])([A-Za-z][A-Za-z0-9_]*)(?![A-Za-z0-9_])/g)) {
    const key = 'word\0' + m[1].toLowerCase()
    if (!entries.has(key)) add(m[1], 'word', m.index)
  }

  // 3. Preserve symbol-suffixed tech tokens like C++ / C#.
  for (const m of text.matchAll(/(?<![A-Za-z0-9_])([A-Za-z][A-Za-z0-9]*[+#]+)(?![A-Za-z0-9_+#])/g)) {
    add(m[1], 'word', m.index)
  }

  // 4. CJK bigrams over contiguous Han runs (surrogate-pair safe via code-point spread).
  for (const m of text.matchAll(/\p{Script=Han}+/gu)) {
    const chars = [...m[0]]
    let offset = m.index
    for (let i = 0; i < chars.length - 1; i++) {
      add(chars[i] + chars[i + 1], 'gram', offset)
      offset += chars[i].length
    }
  }

  return { entries: [...entries.values()], tokenCount: Math.max(wordCount, 1) }
}

function tokenizeQuery(rawQuery) {
  const text = rawQuery.normalize('NFKC').trim()
  if (!text) return { words: [], grams: [], singleHan: null, compact: '' }

  const rawWords = []
  const seenWords = new Set()
  const addWord = w => {
    const lower = w.toLowerCase()
    if (!lower || seenWords.has(lower)) return
    seenWords.add(lower)
    rawWords.push(lower)
  }

  // Symbol-suffixed tokens first (e.g. C++ / C#).
  for (const m of text.matchAll(/(?<![A-Za-z0-9_])([A-Za-z][A-Za-z0-9]*[+#]+)(?![A-Za-z0-9_+#])/g)) {
    addWord(m[1])
  }

  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (!isWordLike) continue
    if (isHan(segment)) {
      for (const m of segment.matchAll(/\p{Script=Han}+/gu)) addWord(m[0])
      for (const m of segment.matchAll(/[A-Za-z0-9_]+/g)) addWord(m[0])
    } else if (/[\p{L}\p{N}]/u.test(segment)) {
      addWord(segment)
    }
  }

  for (const m of text.matchAll(/(?<![A-Za-z0-9_])([A-Za-z][A-Za-z0-9_]*)(?![A-Za-z0-9_])/g)) {
    addWord(m[1])
  }

  // Drop soft Chinese stop words only when substantive terms exist.
  const substantive = rawWords.filter(w => !SOFT_STOP.has(w))
  const words = substantive.length ? substantive : rawWords

  const grams = []
  const seenGrams = new Set()
  for (const m of text.matchAll(/\p{Script=Han}+/gu)) {
    const chars = [...m[0]]
    for (let i = 0; i < chars.length - 1; i++) {
      const bg = chars[i] + chars[i + 1]
      if (SOFT_STOP.has(chars[i]) && SOFT_STOP.has(chars[i + 1])) continue
      if (!seenGrams.has(bg)) {
        seenGrams.add(bg)
        grams.push(bg)
      }
    }
  }

  const compact = compactCompare(text)
  const compactChars = [...compact]
  const singleHan = (compactChars.length === 1 && isHan(compact)) ? compact : null
  return { words, grams, singleHan, compact }
}

function compareEdge(a, b) {
  return (a.predicate < b.predicate ? -1 : a.predicate > b.predicate ? 1 : 0)
    || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0)
    || (a.target < b.target ? -1 : a.target > b.target ? 1 : 0)
    || (a.evidence < b.evidence ? -1 : a.evidence > b.evidence ? 1 : 0)
}

function findBestExcerptPos(text, matchedTerms, rawQuery) {
  const lower = text.normalize('NFKC').toLowerCase()
  const qNorm = rawQuery.normalize('NFKC').trim().toLowerCase()
  if (qNorm.length >= 2) {
    const exactIdx = lower.indexOf(qNorm)
    if (exactIdx >= 0) return exactIdx
  }
  let best = Infinity
  for (const t of matchedTerms) {
    const idx = lower.indexOf(t.toLowerCase())
    if (idx >= 0 && idx < best) best = idx
  }
  return Number.isFinite(best) ? best : 0
}

export function createRetrieval({ store, project, read, links }) {
  check(store && typeof store.get === 'function' && typeof store.all === 'function' &&
    typeof store.run === 'function' && typeof store.atomic === 'function', 'INVALID_INPUT')
  check(typeof project === 'function' && typeof read === 'function' && typeof links === 'function', 'INVALID_INPUT')

  const { get, all, run, atomic } = store

  function indexNodeVersion(id, version, seq) {
    const existing = get('SELECT version FROM search_docs WHERE node=?', id)
    if (existing && existing.version >= version) return
    const node = read({ id, version })
    const text = typeof node.body?.text === 'string' ? node.body.text : ''
    const { entries, tokenCount } = tokenizeDocument(text)

    // Remove stale terms from prior versions before writing the new revision.
    run('DELETE FROM search_terms WHERE node=?', id)
    run(`INSERT OR REPLACE INTO search_docs (node, version, kind, text, token_count, seq)
         VALUES (?, ?, ?, ?, ?, ?)`, id, node.version, node.kind, text, tokenCount, seq)
    for (const entry of entries) {
      run('INSERT INTO search_terms (term, kind, node, tf, first_pos) VALUES (?, ?, ?, ?, ?)',
        entry.term, entry.kind, id, entry.tf, entry.firstPos)
    }
  }

  function advance(limit = 100) {
    return atomic(() => project(CONSUMER, event => {
      if (event.type !== 'node.created' && event.type !== 'node.revised') return
      const target = event.targets?.[0]
      if (!target?.id || !Number.isSafeInteger(target.version) || target.version <= 0) return
      indexNodeVersion(target.id, target.version, event.seq)
    }, limit))
  }

  function search({ query, limit = 20 } = {}) {
    check(typeof query === 'string', 'INVALID_INPUT')
    check(Number.isInteger(limit) && limit > 0 && limit <= 100, 'INVALID_INPUT')

    const parsed = tokenizeQuery(query)
    if (!parsed.words.length && !parsed.grams.length && !parsed.singleHan) return []

    const stats = get('SELECT count(*) AS total, coalesce(avg(token_count), 1) AS avgLen FROM search_docs')
    const totalDocs = stats?.total ?? 0
    if (!totalDocs) return []
    const avgLen = stats.avgLen || 1

    const docCache = new Map()
    const loadDoc = id => {
      if (!docCache.has(id)) docCache.set(id, get('SELECT * FROM search_docs WHERE node=?', id) ?? null)
      return docCache.get(id)
    }

    const hits = new Map() // nodeId -> { doc, score, matchedWords: Set, matchedGrams: Set, firstPos }
    const addScore = (nodeId, delta, label, isWord, firstPos) => {
      const doc = loadDoc(nodeId)
      if (!doc) return
      let entry = hits.get(nodeId)
      if (!entry) {
        entry = { doc, score: 0, matchedWords: new Set(), matchedGrams: new Set(), firstPos: firstPos ?? 0 }
        hits.set(nodeId, entry)
      }
      entry.score += delta
      if (isWord) entry.matchedWords.add(label)
      else entry.matchedGrams.add(label)
      if (firstPos != null && firstPos < entry.firstPos) entry.firstPos = firstPos
    }

    const scoreField = (terms, kind, baseWeight) => {
      for (const term of terms) {
        const postings = all('SELECT node, tf, first_pos FROM search_terms WHERE term=? AND kind=?', term, kind)
        if (!postings.length) continue
        const df = postings.length
        const idf = Math.log1p((totalDocs - df + 0.5) / (df + 0.5))
        // Slight boost for exact ASCII acronyms / identifiers like "BO" or "EI".
        const termBoost = (kind === 'word' && isAsciiWord(term)) ? 1.25 : 1.0
        for (const row of postings) {
          const doc = loadDoc(row.node)
          if (!doc) continue
          const norm = 0.25 + 0.75 * (doc.token_count / avgLen)
          const bm25 = baseWeight * termBoost * idf * (row.tf * 2.2) / (row.tf + 1.2 * norm)
          addScore(row.node, bm25, term, kind === 'word', row.first_pos)
        }
      }
    }

    scoreField(parsed.words, 'word', 1.0)
    scoreField(parsed.grams, 'gram', 0.45)

    // Single-Han character fallback (e.g. searching "堆" or "熵" inside compound Chinese words).
    if (parsed.singleHan) {
      for (const row of all('SELECT node, text FROM search_docs WHERE instr(text, ?) > 0', parsed.singleHan)) {
        const pos = row.text.indexOf(parsed.singleHan)
        addScore(row.node, 1.0, parsed.singleHan, true, pos >= 0 ? pos : 0)
      }
    }

    if (!hits.size) return []

    // Apply phrase & full-term coverage boosts so exact matches ("标准 BO") rank cleanly ahead of partial overlaps.
    const queryWordCount = parsed.words.length
    const directList = []
    for (const entry of hits.values()) {
      const compactDoc = compactCompare(entry.doc.text)
      const exactPhrase = parsed.compact.length >= 2 && compactDoc.includes(parsed.compact)
      const wordCoverage = queryWordCount > 0 ? entry.matchedWords.size / queryWordCount : 0
      const finalScore = Number((
        entry.score +
        (exactPhrase ? 2.5 : 0) +
        (queryWordCount > 1 && wordCoverage === 1 ? 1.2 : wordCoverage * 0.4)
      ).toFixed(6))

      const matchedTerms = [...entry.matchedWords, ...entry.matchedGrams].slice(0, 8)
      directList.push({
        id: entry.doc.node,
        version: entry.doc.version,
        doc: entry.doc,
        score: finalScore,
        exactPhrase: exactPhrase ? 1 : 0,
        matchedTerms,
        firstPos: findBestExcerptPos(entry.doc.text, matchedTerms, query)
      })
    }

    directList.sort((a, b) =>
      (b.score - a.score)
      || (b.exactPhrase - a.exactPhrase)
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      || (b.version - a.version)
    )

    // One-hop knowledge-edge expansion from direct hits, strictly deduplicated against direct hits.
    const directIds = new Set(directList.map(d => d.id))
    const relatedMap = new Map() // neighborId -> { id, version, doc, score, via, edge }

    for (const hit of directList) {
      const edges = links(hit.id)
      if (!Array.isArray(edges) || !edges.length) continue
      const sortedEdges = [...edges].sort(compareEdge)
      for (const edge of sortedEdges) {
        const neighborId = edge.source === hit.id ? edge.target : edge.source
        if (!neighborId || neighborId === hit.id || directIds.has(neighborId)) continue
        const neighborDoc = loadDoc(neighborId)
        // Respect projection boundary: only surface indexed nodes with fixed projected version.
        if (!neighborDoc) continue

        const weight = PREDICATE_WEIGHT[edge.predicate] ?? 0.6
        const relScore = Number((hit.score * weight).toFixed(6))
        const candidate = {
          id: neighborDoc.node,
          version: neighborDoc.version,
          doc: neighborDoc,
          score: relScore,
          via: { id: hit.id, version: hit.version },
          edge: {
            source: edge.source,
            target: edge.target,
            predicate: edge.predicate,
            evidence: edge.evidence
          }
        }
        const prev = relatedMap.get(neighborId)
        if (!prev || candidate.score > prev.score ||
            (candidate.score === prev.score && (
              candidate.via.id < prev.via.id ||
              (candidate.via.id === prev.via.id && compareEdge(candidate.edge, prev.edge) < 0)
            ))) {
          relatedMap.set(neighborId, candidate)
        }
      }
    }

    const relatedList = [...relatedMap.values()].sort((a, b) =>
      (b.score - a.score)
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      || (b.version - a.version)
    )

    const formattedDirect = directList.map(d => ({
      ref: { id: d.id, version: d.version },
      excerpt: makeExcerpt(d.doc.text, d.firstPos),
      reason: {
        kind: 'match',
        terms: d.matchedTerms,
        summary: `命中词项：${d.matchedTerms.join('、')}`
      }
    }))

    const formattedRelated = relatedList.map(r => ({
      ref: { id: r.id, version: r.version },
      excerpt: makeExcerpt(r.doc.text, 0),
      reason: {
        kind: 'related',
        via: r.via,
        edge: r.edge,
        summary: `经由 ${r.edge.predicate} 关联`
      }
    }))

    return formattedDirect.concat(formattedRelated).slice(0, limit)
  }

  return Object.freeze({ advance, search })
}
