// Selection resolver and cross-version anchor relocator for runtime/content.
// Depends only on injected read / children interfaces (plus optional lexicon).
// Never mutates the original user anchor; returns explicit raw + candidate options.
import { check, required } from '../core/store.mjs'

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })

const DEFAULT_LEXICON = [
  '标准 BO', '标准BO', '贝叶斯优化', 'Bayesian Optimization',
  '代理模型', '高斯过程回归', '高斯过程', '采集函数', '期望改进',
  '开环零点', '闭环极点', '根轨迹', '劳斯判据', '相角裕度', '幅值裕度',
  '动态规划', '贪心算法', '分治法', '堆排序', '最小生成树', '最短路径',
  '自注意力机制', '多头注意力', '反向传播', '梯度下降', '奇异值分解'
]

const PAIR_MAP = new Map([['(', ')'], ['（', '）'], ['[', ']'], ['「', '」'], ['《', '》']])
const CLOSE_TO_OPEN = new Map([...PAIR_MAP].map(([o, c]) => [c, o]))
const ASCII_WORD = /[A-Za-z0-9_]/
const CONTEXT_WINDOW = 32

function isLowSurrogate(text, idx) {
  if (idx < 0 || idx >= text.length) return false
  const code = text.charCodeAt(idx)
  return code >= 0xdc00 && code <= 0xdfff
}

function isHighSurrogate(text, idx) {
  if (idx < 0 || idx >= text.length) return false
  const code = text.charCodeAt(idx)
  return code >= 0xd800 && code <= 0xdbff
}

function validateSelection(selection, read) {
  check(selection && typeof selection === 'object', 'INVALID_SELECTION')
  const { id, version, start, end, exact } = selection
  required(id)
  check(Number.isSafeInteger(version) && version > 0, 'INVALID_SELECTION')
  const node = read({ id, version })
  const text = node?.body?.text
  check(typeof text === 'string', 'INVALID_SELECTION')
  check(
    Number.isInteger(start) && Number.isInteger(end) &&
    start >= 0 && end > start && end <= text.length &&
    !isLowSurrogate(text, start) && !isLowSurrogate(text, end) &&
    text.slice(start, end) === exact && exact.isWellFormed(),
    'INVALID_SELECTION'
  )
  return { node, text, clean: { id, version, start, end, exact } }
}

function extractContext(text, start, end) {
  const prefix = text.slice(Math.max(0, start - CONTEXT_WINDOW), start).toWellFormed()
  const suffix = text.slice(end, Math.min(text.length, end + CONTEXT_WINDOW)).toWellFormed()
  return { prefix, suffix }
}

function expandAsciiBounds(text, start, end) {
  let s = start
  let e = end
  if (s > 0 && ASCII_WORD.test(text[s]) && ASCII_WORD.test(text[s - 1])) {
    while (s > 0 && ASCII_WORD.test(text[s - 1])) s--
  }
  if (e < text.length && ASCII_WORD.test(text[e - 1]) && ASCII_WORD.test(text[e])) {
    while (e < text.length && ASCII_WORD.test(text[e])) e++
  }
  return [s, e]
}

function expandSegmentBounds(text, start, end) {
  let s = start
  let e = end
  for (const { segment, index, isWordLike } of segmenter.segment(text)) {
    if (!isWordLike) continue
    const segStart = index
    const segEnd = index + segment.length
    if (segStart < s && s < segEnd) s = segStart
    if (segStart < e && e < segEnd) e = segEnd
  }
  return expandAsciiBounds(text, s, e)
}

function expandBracketPair(text, start, end) {
  let s = start
  let e = end
  const slice = text.slice(s, e)
  // Unclosed opening bracket at end whose matching closer sits immediately after end.
  for (const [open, close] of PAIR_MAP) {
    const opens = slice.split(open).length - 1
    const closes = slice.split(close).length - 1
    if (opens > closes && e < text.length && text[e] === close) {
      e += 1
    }
  }
  for (const [close, open] of CLOSE_TO_OPEN) {
    const opens = slice.split(open).length - 1
    const closes = slice.split(close).length - 1
    if (closes > opens && s > 0 && text[s - 1] === open) {
      s -= 1
    }
  }
  return [s, e]
}

function findLexiconSpans(text, start, end, lexicon) {
  const lower = text.toLowerCase()
  const rawLen = end - start
  const matches = []
  const seen = new Set()

  for (const rawTerm of lexicon) {
    if (typeof rawTerm !== 'string') continue
    const term = rawTerm.trim()
    if (term.length < 2) continue
    const needle = term.toLowerCase()
    let pos = lower.indexOf(needle)
    while (pos !== -1) {
      const tStart = pos
      const tEnd = pos + needle.length
      if (!isLowSurrogate(text, tStart) && !isLowSurrogate(text, tEnd)) {
        const overlap = Math.min(end, tEnd) - Math.max(start, tStart)
        // Must overlap meaningfully with the raw selection and expand/correct it.
        const covers = tStart <= start && tEnd >= end && (tStart < start || tEnd > end)
        const strongOverlap = overlap >= Math.max(2, Math.ceil(rawLen * 0.5)) && (tStart !== start || tEnd !== end)
        if (covers || strongOverlap) {
          const key = `${tStart}:${tEnd}`
          if (!seen.has(key)) {
            seen.add(key)
            matches.push({
              start: tStart,
              end: tEnd,
              exact: text.slice(tStart, tEnd),
              covers: covers ? 1 : 0,
              overlap,
              term
            })
          }
        }
      }
      pos = lower.indexOf(needle, pos + 1)
    }
  }
  matches.sort((a, b) =>
    (b.covers - a.covers) ||
    (b.overlap - a.overlap) ||
    ((a.end - a.start) - (b.end - b.start)) ||
    (a.start - b.start)
  )
  return matches
}

function commonSuffixLen(a, b) {
  const ca = [...a]
  const cb = [...b]
  let i = ca.length - 1
  let j = cb.length - 1
  let matched = 0
  while (i >= 0 && j >= 0 && ca[i] === cb[j]) {
    matched++
    i--
    j--
  }
  return matched
}

function commonPrefixLen(a, b) {
  const ca = [...a]
  const cb = [...b]
  let i = 0
  let matched = 0
  while (i < ca.length && i < cb.length && ca[i] === cb[i]) {
    matched++
    i++
  }
  return matched
}

function scoreContext(expectedPrefix, expectedSuffix, candPrefix, candSuffix) {
  const left = commonSuffixLen(expectedPrefix, candPrefix)
  const right = commonPrefixLen(expectedSuffix, candSuffix)
  // Also tolerate whitespace edits in surrounding prose.
  const leftTrim = commonSuffixLen(expectedPrefix.replace(/\s+/g, ''), candPrefix.replace(/\s+/g, ''))
  const rightTrim = commonPrefixLen(expectedSuffix.replace(/\s+/g, ''), candSuffix.replace(/\s+/g, ''))
  const raw = left + right
  const normalized = Math.round((leftTrim + rightTrim) * 0.5)
  return Math.max(raw, normalized)
}

export function createResolver({ read, children, lexicon: baseLexicon = [] }) {
  check(typeof read === 'function' && typeof children === 'function', 'INVALID_INPUT')
  const staticLexicon = [...new Set([...DEFAULT_LEXICON, ...(Array.isArray(baseLexicon) ? baseLexicon : [])])]

  function resolveSelection(selection, options = {}) {
    const { text, clean } = validateSelection(selection, read)
    const { id, version, start, end } = clean
    const mergedLexicon = Array.isArray(options?.lexicon) && options.lexicon.length
      ? [...new Set([...options.lexicon, ...staticLexicon])]
      : staticLexicon

    const candidates = []
    const seen = new Set([`${start}:${end}`])
    const pushCand = (cStart, cEnd, reason) => {
      if (cStart < 0 || cEnd <= cStart || cEnd > text.length) return
      if (isLowSurrogate(text, cStart) || isLowSurrogate(text, cEnd)) return
      const key = `${cStart}:${cEnd}`
      if (seen.has(key)) return
      const exact = text.slice(cStart, cEnd)
      if (!exact.isWellFormed()) return
      seen.add(key)
      candidates.push({
        selection: { id, version, start: cStart, end: cEnd, exact },
        reason
      })
    }

    // 1. Lexicon / glossary completion (e.g. "准 BO" -> "标准 BO")
    for (const m of findLexiconSpans(text, start, end, mergedLexicon)) {
      pushCand(m.start, m.end, `词表术语补全：${m.exact}`)
    }

    // 2. Original text word-boundary alignment (Chinese ICU words + ASCII identifier boundaries)
    const [bs, be] = expandSegmentBounds(text, start, end)
    if (bs !== start || be !== end) {
      pushCand(bs, be, `原文词界对齐：${text.slice(bs, be)}`)
    }

    // 3. Matching bracket / quote completion (e.g. "μ(x" -> "μ(x)")
    const [ps, pe] = expandBracketPair(text, start, end)
    if (ps !== start || pe !== end) {
      pushCand(ps, pe, `成对符号补全：${text.slice(ps, pe)}`)
    }

    return { raw: clean, candidates }
  }

  function relocate(selection, toVersion) {
    check(Number.isSafeInteger(toVersion) && toVersion > 0, 'INVALID_INPUT')
    const { text: oldText, clean } = validateSelection(selection, read)
    const { id, version: fromVersion, start, end, exact } = clean
    const targetNode = read({ id, version: toVersion })
    const targetText = targetNode?.body?.text
    check(typeof targetText === 'string', 'INVALID_INPUT')

    // Fast path: identical version preserves exact original coordinates.
    if (toVersion === fromVersion) {
      const ctx = extractContext(targetText, start, end)
      return {
        status: 'exact',
        candidates: [{ ...clean, ...ctx, reason: '同版本原位精确匹配' }]
      }
    }

    // Prefer explicit anchor prefix/suffix if supplied; otherwise derive from old revision.
    const derived = extractContext(oldText, start, end)
    const expectedPrefix = typeof selection.prefix === 'string' ? selection.prefix : derived.prefix
    const expectedSuffix = typeof selection.suffix === 'string' ? selection.suffix : derived.suffix

    // Collect every exact, surrogate-boundary-valid occurrence of `exact` in targetText.
    const occurrences = []
    let pos = targetText.indexOf(exact)
    while (pos !== -1) {
      const occStart = pos
      const occEnd = pos + exact.length
      if (!isLowSurrogate(targetText, occStart) && !isLowSurrogate(targetText, occEnd) &&
          !isHighSurrogate(targetText, occEnd - 1)) {
        const ctx = extractContext(targetText, occStart, occEnd)
        const score = scoreContext(expectedPrefix, expectedSuffix, ctx.prefix, ctx.suffix)
        occurrences.push({
          id,
          version: toVersion,
          start: occStart,
          end: occEnd,
          exact,
          prefix: ctx.prefix,
          suffix: ctx.suffix,
          score
        })
      }
      pos = targetText.indexOf(exact, pos + 1)
    }

    if (!occurrences.length) {
      return { status: 'missing', candidates: [] }
    }

    if (occurrences.length === 1) {
      const only = occurrences[0]
      return {
        status: 'exact',
        candidates: [{
          id: only.id,
          version: only.version,
          start: only.start,
          end: only.end,
          exact: only.exact,
          prefix: only.prefix,
          suffix: only.suffix,
          reason: only.start === start ? '原位精确重定位' : '唯一出现并按偏移重定位'
        }]
      }
    }

    // Multiple occurrences (repeated phrase): disambiguate via surrounding context.
    occurrences.sort((a, b) => (b.score - a.score) || (Math.abs(a.start - start) - Math.abs(b.start - start)) || (a.start - b.start))
    const best = occurrences[0]
    const second = occurrences[1]
    const clearWinner = best.score > 0 && (second.score === 0 || best.score >= second.score + 2)

    if (clearWinner) {
      return {
        status: 'exact',
        candidates: [{
          id: best.id,
          version: best.version,
          start: best.start,
          end: best.end,
          exact: best.exact,
          prefix: best.prefix,
          suffix: best.suffix,
          reason: `重复短语经上下文唯一消歧（匹配度 ${best.score} > ${second.score}）`
        }]
      }
    }

    return {
      status: 'ambiguous',
      candidates: occurrences.map(o => ({
        id: o.id,
        version: o.version,
        start: o.start,
        end: o.end,
        exact: o.exact,
        prefix: o.prefix,
        suffix: o.suffix,
        reason: `存在多处候选位置（上下文匹配度 ${o.score}），需学习者确认`
      }))
    }
  }

  return Object.freeze({ resolveSelection, relocate })
}
