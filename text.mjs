// Deterministic text cleaning, Chinese-aware tokenization, chapter intent
// extraction, and concept canonicalization for KnowFlow.

const zhSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });

const STOP_EN = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'do', 'eg', 'et', 'al',
  'for', 'from', 'has', 'have', 'he', 'her', 'his', 'ie', 'if', 'in', 'into',
  'is', 'it', 'its', 'may', 'no', 'not', 'of', 'on', 'or', 'our', 'per', 'pp',
  're', 'so', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these',
  'they', 'this', 'those', 'to', 'up', 'us', 'use', 'used', 'using', 'via',
  'vs', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'will',
  'with', 'you', 'your', 'page', 'fig', 'figure', 'table', 'section', 'chapter'
]);

const STOP_ZH = new Set([
  '的', '了', '和', '与', '及', '或', '是', '在', '中', '上', '下', '对', '把',
  '被', '将', '由', '从', '到', '为', '以', '于', '而', '且', '但', '并', '也',
  '都', '就', '还', '很', '更', '最', '这', '那', '其', '此', '之', '个', '种',
  '等', '如', '若', '则', '因', '故', '所以', '因为', '如果', '可以', '能够',
  '需要', '进行', '通过', '使用', '利用', '问题', '方法', '内容', '介绍', '概述',
  '简介', '总结', '小结', '复习', '练习', '作业', '思考', '目录', '参考', '附录',
  '例子', '示例', '案例', '部分', '概念', '原理', '基础', '知识', '学习', '理解',
  '怎么', '什么', '为什么', '如何', '哪里', '区别', '关系', '特点', '应用', '说明'
]);

// Common bilingual / synonym seed groups (canonical first, followed by aliases).
// Users and ingest pipelines can register additional aliases dynamically in SQLite.
export const SEED_CONCEPT_GROUPS = [
  ['动态规划', 'Dynamic Programming', 'DP', '动态规划算法', '动态规划法'],
  ['贪心算法', 'Greedy Algorithm', 'Greedy', '贪心法', '贪心策略'],
  ['分治法', 'Divide and Conquer', '分治策略', '分治算法'],
  ['回溯法', 'Backtracking', '回溯算法', '回溯搜索'],
  ['分支限界法', 'Branch and Bound', '分支限界'],
  ['复杂度分析', 'Complexity Analysis', '时间复杂度', '空间复杂度'],
  ['自注意力机制', 'Self-Attention', 'Self Attention', '自注意力'],
  ['多头注意力', 'Multi-Head Attention', 'Multi Head Attention', '多头注意力机制'],
  ['反向传播', 'Backpropagation', 'Backprop', 'BP算法', '反向传播算法'],
  ['梯度下降', 'Gradient Descent', 'GD', '梯度下降法'],
  ['奇异值分解', 'Singular Value Decomposition', 'SVD'],
  ['位置编码', 'Positional Encoding', 'PE'],
  ['队列', 'Queue', 'FIFO', '先进先出'],
  ['栈', 'Stack', 'LIFO', '后进先出'],
  ['堆排序', 'Heap Sort', 'Heapsort', '堆'],
  ['二叉树', 'Binary Tree'],
  ['最短路径', 'Shortest Path', 'Dijkstra', '迪杰斯特拉算法'],
  ['最小生成树', 'Minimum Spanning Tree', 'MST', 'Prim算法', 'Kruskal算法'],
  ['条件概率', 'Conditional Probability', '贝叶斯定理', 'Bayes Theorem']
];

const CN_DIGITS = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };

export function chineseToNumber(raw) {
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Number(raw);
  let total = 0;
  let current = 0;
  for (const ch of raw) {
    if (ch === '十') {
      total += (current || 1) * 10;
      current = 0;
    } else if (ch === '百') {
      total += (current || 1) * 100;
      current = 0;
    } else if (Object.hasOwn(CN_DIGITS, ch)) {
      current = CN_DIGITS[ch];
    } else {
      return null;
    }
  }
  const n = total + current;
  return n > 0 ? n : null;
}

export function cleanExtractedText(raw) {
  if (typeof raw !== 'string' || !raw) return '';
  // NFKC converts ligatures (ﬁ -> fi, ﬂ -> fl) and full-width ASCII to standard forms.
  const normalized = raw
    .normalize('NFKC')
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n');

  const cleanedLines = [];
  for (const rawLine of normalized.split('\n')) {
    const line = rawLine.replace(/[ \t]+/g, ' ').trim();
    if (!line) continue;
    // Drop isolated page-number or PDF font-ligature noise lines (e.g. "Ie", "be", "- 12 -").
    if (/^[-–—\s]*\d{1,4}[-–—\s]*$/.test(line)) continue;
    if (/^(?:page|p\.)\s*\d+$/i.test(line)) continue;
    if (/^[A-Za-z]{1,2}$/.test(line)) continue;
    cleanedLines.push(line);
  }
  return cleanedLines.join('\n').trim();
}

export function extractChapterNumbers(text) {
  if (!text) return [];
  const nums = new Set();
  const patterns = [
    /第\s*([零〇一二两三四五六七八九十百\d]{1,4})\s*[章讲课单元]/g,
    /\b(?:chapter|chap\.?|ch\.?|lecture|unit)\s*(\d{1,3})\b/gi
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const n = chineseToNumber(m[1]);
      if (n !== null && n <= 200) nums.add(n);
    }
  }
  return [...nums];
}

export function extractChapterIntent(query) {
  const nums = extractChapterNumbers(query);
  return nums.length ? nums[0] : null;
}

const isCjk = str => /[\u4e00-\u9fff]/.test(str);

export function tokenizeText(text) {
  if (!text) return [];
  const clean = text.normalize('NFKC');
  const tokens = [];
  const seen = new Set();
  const push = tok => {
    const t = tok.trim().toLowerCase();
    if (!t) return;
    tokens.push(t);
  };

  for (const { segment, isWordLike } of zhSegmenter.segment(clean)) {
    if (!isWordLike) continue;
    const s = segment.trim();
    if (!s) continue;
    if (isCjk(s)) {
      push(s);
      if (s.length >= 2) {
        for (let i = 0; i < s.length - 1; i++) {
          push(s.slice(i, i + 2));
        }
      }
    } else {
      const lower = s.toLowerCase();
      if (lower.length === 1 && !/\d/.test(lower)) continue;
      if (STOP_EN.has(lower)) continue;
      push(lower);
      if (/[-_]/.test(lower)) {
        for (const part of lower.split(/[-_]+/)) {
          if (part.length >= 2 && !STOP_EN.has(part)) push(part);
        }
      }
    }
  }

  // Add cross-segment CJK bigrams on contiguous Han runs so phrases split by
  // Intl.Segmenter (e.g. "动态" + "规划") also produce bridging bigram "态规".
  for (const match of clean.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const run = match[0];
    for (let i = 0; i < run.length - 1; i++) {
      const bg = run.slice(i, i + 2);
      if (!seen.has(bg)) {
        seen.add(bg);
        push(bg);
      }
    }
  }

  for (const n of extractChapterNumbers(clean)) {
    push(`ch${n}`);
    push(`第${n}章`);
  }

  return tokens;
}

export function tokenizeForFts(text) {
  return tokenizeText(text).join(' ');
}

export function extractQueryTerms(query) {
  if (!query) return [];
  const clean = query.normalize('NFKC');
  const terms = [];
  const seen = new Set();
  const add = t => {
    const v = t.trim().toLowerCase();
    if (!v || seen.has(v)) return;
    seen.add(v);
    terms.push(v);
  };

  for (const { segment, isWordLike } of zhSegmenter.segment(clean)) {
    if (!isWordLike) continue;
    const s = segment.trim();
    if (!s) continue;
    if (isCjk(s)) {
      if (STOP_ZH.has(s)) continue;
      if (s.length === 1 && clean.replace(/\s+/g, '').length > 2) continue;
      add(s);
      if (s.length > 2) {
        for (let i = 0; i < s.length - 1; i++) {
          const bg = s.slice(i, i + 2);
          if (!STOP_ZH.has(bg)) add(bg);
        }
      }
    } else {
      const lower = s.toLowerCase();
      if (lower.length < 2 && !/\d/.test(lower)) continue;
      if (STOP_EN.has(lower)) continue;
      add(lower);
    }
  }

  for (const n of extractChapterNumbers(clean)) {
    add(`ch${n}`);
    add(`第${n}章`);
  }

  // Fallback for very short or all-stopword queries: keep raw CJK bigrams/chars.
  if (!terms.length) {
    const cjk = clean.match(/[\u4e00-\u9fff]+/g)?.join('') ?? '';
    for (let i = 0; i < cjk.length - 1; i++) add(cjk.slice(i, i + 2));
    if (!terms.length && cjk) add(cjk);
  }
  return terms;
}

export function normalizeConceptKey(name) {
  if (typeof name !== 'string') return '';
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-_·•'"“”‘’()（）【】[\]《》「」:：,，.。;；!！?？/\\]+/g, '')
    .trim();
}

export function isValidConceptLabel(label) {
  const cleaned = (label ?? '').normalize('NFKC').trim();
  if (!cleaned || cleaned.length > 36) return false;
  if (/^\d+(?:\.\d+)*$/.test(cleaned)) return false;
  // Reject PPT/PDF slide bookmark boilerplate & unbalanced bracket fragments (e.g. "Slide 1", "ort )").
  if (/^(?:slide|page|幻灯片|第\s*\d+\s*页)\s*\d*$/i.test(cleaned)) return false;
  if (/^[()（）[\]【】]|(?<!\S)[()（）]|[()（）](?!\S)/.test(cleaned)) {
    const open = (cleaned.match(/[（(]/g) ?? []).length;
    const close = (cleaned.match(/[）)]/g) ?? []).length;
    if (open !== close) return false;
  }
  const hasCjk = isCjk(cleaned);
  if (hasCjk) {
    const cjkOnly = cleaned.replace(/[^\u4e00-\u9fff]/g, '');
    if (cjkOnly.length < 2 || STOP_ZH.has(cleaned)) return false;
    return true;
  }
  // English / acronym concept must be >= 2 chars and not in stopword / PDF ligature noise list.
  const lower = cleaned.toLowerCase();
  if (lower.length < 2 || STOP_EN.has(lower)) return false;
  if (/^[a-z]{2}$/.test(lower) && !/^(dp|gd|pe|ml|dl|ai|os|db|lr|nn|qa|ir|io)$/.test(lower)) return false;
  return /[a-z]/i.test(lower);
}

function stripHeadingDecoration(raw) {
  return raw
    .normalize('NFKC')
    .replace(/^#+\s*/, '')
    .replace(/^第\s*[零〇一二两三四五六七八九十百\d]+\s*[章节讲课节单元]\s*[：:.\-、\s]*/i, '')
    .replace(/^(?:chapter|section|lecture|unit|part)\s*\d+(?:\.\d+)*\s*[：:.\-\s]*/i, '')
    .replace(/^\d+(?:\.\d+)*\s*[、.)）:\-：]?\s*/, '')
    .replace(/^[一二三四五六七八九十]+\s*[、.．]\s*/, '')
    // Strip slide continuation markers like "(2)", "（续）", and dangling unmatched brackets.
    .replace(/\s*[（(]\s*(?:\d+|续|上|下|一|二|三)\s*[）)]\s*$/g, '')
    .replace(/[（(\[]\s*$/, '')
    .replace(/^\s*[）)\]]/, '')
    .trim();
}

// Parse labels like "动态规划（Dynamic Programming, DP）" into primary + aliases.
export function splitConceptWithAliases(raw) {
  const text = (raw ?? '').normalize('NFKC')
    .replace(/\s*[（(]\s*(?:\d+|续|上|下)\s*[）)]\s*$/g, '')
    .replace(/[（(\[]\s*$/, '')
    .trim();
  if (!text) return null;
  const open = (text.match(/[（(]/g) ?? []).length;
  const close = (text.match(/[）)]/g) ?? []).length;
  if (open !== close) return null;
  const match = text.match(/^(.+?)\s*[（(]([^()（）]{2,48})[）)]$/);
  if (match) {
    const primary = match[1].trim();
    const innerAliases = match[2]
      .split(/[,，/、;；]+/)
      .map(x => x.trim())
      .filter(isValidConceptLabel);
    if (isValidConceptLabel(primary)) {
      return { name: primary, aliases: innerAliases };
    }
    if (innerAliases.length) {
      return { name: innerAliases[0], aliases: innerAliases.slice(1) };
    }
    return null;
  }
  return isValidConceptLabel(text) ? { name: text, aliases: [] } : null;
}

export function extractConceptCandidates(text, headingPath = '') {
  const found = new Map(); // norm -> { name, aliases: Set, confidence, weight }
  const add = (rawName, aliases = [], confidence = 'EXTRACTED', weight = 1.0) => {
    const parsed = splitConceptWithAliases(rawName);
    if (!parsed) return;
    const key = normalizeConceptKey(parsed.name);
    if (!key) return;
    let entry = found.get(key);
    if (!entry) {
      entry = { name: parsed.name, aliases: new Set(), confidence, weight };
      found.set(key, entry);
    } else {
      entry.weight = Math.max(entry.weight, weight);
      if (confidence === 'EXTRACTED') entry.confidence = 'EXTRACTED';
    }
    for (const a of [...parsed.aliases, ...aliases]) {
      if (isValidConceptLabel(a) && normalizeConceptKey(a) !== key) {
        entry.aliases.add(a.normalize('NFKC').trim());
      }
    }
  };

  // 1. Heading path segments (high confidence, high weight).
  if (headingPath) {
    for (const part of headingPath.split(/\s*(?:>|\/|——+|—+)\s*/)) {
      const stripped = stripHeadingDecoration(part);
      if (!stripped) continue;
      // Split compound headings like "贪心算法与动态规划"
      const pieces = stripped.length > 14 ? stripped.split(/[、与和及]+/) : [stripped];
      for (const piece of pieces) {
        const cleanPiece = stripHeadingDecoration(piece);
        if (cleanPiece.length >= 2 && cleanPiece.length <= 28) {
          add(cleanPiece, [], 'EXTRACTED', 1.5);
        }
      }
    }
  }

  const normalized = (text ?? '').normalize('NFKC');

  // 2. Bilingual parenthetical terms: "中文术语（English Term）" or "English Term (中文术语)"
  for (const m of normalized.matchAll(/([\u4e00-\u9fff]{2,12})\s*[（(]([A-Za-z][A-Za-z0-9\s\-/,]{1,40})[）)]/g)) {
    const aliases = m[2].split(/[,/]+/).map(x => x.trim()).filter(isValidConceptLabel);
    add(m[1], aliases, 'EXTRACTED', 1.4);
  }
  for (const m of normalized.matchAll(/\b([A-Za-z][A-Za-z0-9\- ]{2,30})\s*[（(]([\u4e00-\u9fff]{2,12})[）)]/g)) {
    add(m[2], [m[1].trim()], 'EXTRACTED', 1.4);
  }

  // 3. Markdown bold / quoted key terms: **概念**, 「概念」
  for (const m of normalized.matchAll(/\*\*([^*\n]{2,24})\*\*/g)) {
    add(m[1], [], 'EXTRACTED', 1.2);
  }
  for (const m of normalized.matchAll(/[「『]([^「」『』\n]{2,20})[」』]/g)) {
    add(m[1], [], 'EXTRACTED', 1.1);
  }

  // 4. Match known seed concepts appearing in text (ensures cross-file alignment even without headings).
  const lowerBody = normalized.toLowerCase();
  for (const group of SEED_CONCEPT_GROUPS) {
    const canonical = group[0];
    for (const term of group) {
      const isAscii = /^[A-Za-z0-9\s\-]+$/.test(term);
      if (isAscii) {
        const re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (re.test(normalized)) {
          add(canonical, term === canonical ? [] : [term], 'INFERRED', 1.0);
          break;
        }
      } else if (lowerBody.includes(term.toLowerCase())) {
        add(canonical, term === canonical ? [] : [term], 'INFERRED', 1.0);
        break;
      }
    }
  }

  return [...found.values()].map(item => ({
    name: item.name,
    aliases: [...item.aliases],
    confidence: item.confidence,
    weight: item.weight
  }));
}

export function charBigrams(text) {
  const clean = (text ?? '').normalize('NFKC').toLowerCase().replace(/[^\u4e00-\u9fffa-z0-9]+/g, '');
  const set = new Set();
  for (let i = 0; i < clean.length - 1; i++) {
    set.add(clean.slice(i, i + 2));
  }
  return set;
}

export function overlapScore(queryBigrams, docBigrams) {
  if (!queryBigrams.size || !docBigrams.size) return 0;
  let hits = 0;
  for (const bg of queryBigrams) {
    if (docBigrams.has(bg)) hits++;
  }
  return hits / Math.sqrt(queryBigrams.size * Math.min(docBigrams.size, queryBigrams.size * 8));
}
