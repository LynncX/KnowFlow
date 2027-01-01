import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { makeServer } from '../server.mjs';
import { cleanExtractedText, extractConceptCandidates } from '../legacy/text.mjs';

function samplePdf(pageTexts) {
  const esc = s => s.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
  const stream = text => `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`;
  const count = pageTexts.length;
  const fontObjId = 3 + count * 2;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, i) => `${3 + i} 0 R`).join(' ')}] /Count ${count} >>`
  ];
  for (let i = 0; i < count; i++) {
    const contentId = 3 + count + i;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << /Font << /F1 ${fontObjId} 0 R >> >> /Contents ${contentId} 0 R >>`);
  }
  for (const text of pageTexts) {
    objects.push(stream(`BT /F1 18 Tf 30 330 Td (${esc(text)}) Tj ET`));
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const [i, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test('text cleaning removes PDF ligature/page-number noise without polluting concepts', () => {
  const dirty = '  - 12 - \nIe\nbe\nPage 3\nChapter 2: Dynamic Programming\nﬁrst step uses ﬂow and **最优子结构**.\n';
  const clean = cleanExtractedText(dirty);
  assert.doesNotMatch(clean, /^Ie$/m);
  assert.doesNotMatch(clean, /^be$/m);
  assert.doesNotMatch(clean, /Page 3/);
  assert.match(clean, /first step uses flow/);

  const concepts = extractConceptCandidates(clean, '第2章 动态规划（Dynamic Programming）');
  const names = concepts.map(c => c.name);
  assert.ok(names.includes('动态规划'));
  assert.ok(names.includes('最优子结构'));
  assert.ok(!names.includes('Ie'));
  assert.ok(!names.includes('be'));

  // Regression: PPT-exported PDF bookmark noise ("Slide 1", "简单选择排序(", "ort )", "堆排序——堆 (2)")
  const slideConcepts = extractConceptCandidates(
    '简单选择排序(Selection sort)',
    'Slide 1 > 堆排序——堆 (2) > 简单选择排序( > ort )'
  ).map(c => c.name);
  assert.ok(slideConcepts.includes('堆排序'));
  assert.ok(slideConcepts.includes('简单选择排序'));
  assert.ok(!slideConcepts.includes('Slide 1'));
  assert.ok(!slideConcepts.some(n => /[()（）]/.test(n)));
});

test('SQLite store: multi-format ingest, Chinese concept dedup, FTS5 search, disambiguation, restart and migration', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'knowflow-index-'));
  const directory = join(temp, 'library');

  // Seed a legacy meta.json directory (simulating existing video with captions before SQLite upgrade).
  const legacyId = '11111111-1111-4111-8111-111111111111';
  await mkdir(join(directory, legacyId), { recursive: true });
  await writeFile(join(directory, legacyId, 'meta.json'), JSON.stringify({
    id: legacyId,
    name: '算法网课_贪心与DP.mp4',
    ext: '.mp4',
    kind: 'video',
    duration: 90,
    stream: 0,
    cues: [
      { start: 0, end: 28, text: '这一段讲解贪心法的核心：每一步做出局部最优选择。' },
      { start: 30, end: 60, text: '接下来我们对比 Dynamic Programming 与贪心策略的本质区别。' }
    ]
  }));

  let capturedPromptText = '';
  const mockComplete = async (instruction, content, validate) => {
    capturedPromptText = typeof content === 'string'
      ? content
      : content.filter(x => x.type === 'text').map(x => x.text).join('\n');
    if (instruction.includes('推荐最相关的')) {
      const m = capturedPromptText.match(/\b(a\d+)\s*\|.*?(?:动态规划|Dynamic Programming|DP)/i);
      const anchor = m ? m[1] : 'a1';
      return validate({ steps: [{ anchor, title: '动态规划核心状态转移', reason: '直接匹配当前学习目标' }] });
    }
    if (instruction.includes('解答')) {
      return validate({ answer: '动态规划通过重叠子问题和状态转移避免重复计算。' });
    }
    return validate({ steps: [{ anchor: 'a1', title: '默认步骤', reason: '基础入门' }] });
  };

  let server;
  const boot = async () => {
    server = await makeServer({ directory, aiEnabled: true, complete: mockComplete });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return `http://127.0.0.1:${server.address().port}`;
  };

  try {
    let base = await boot();
    const request = (url, opts) => fetch(base + url, opts);
    const asJson = async (res, status = 200) => {
      const payload = await res.json();
      assert.equal(res.status, status, JSON.stringify(payload));
      return payload;
    };
    const upload = (name, body, series = '') => {
      const q = new URLSearchParams({ name, ...(series ? { series } : {}) });
      return request('/api/media?' + q.toString(), { method: 'POST', body });
    };
    const post = (url, value) => request(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value)
    });

    // 1. Legacy video meta.json was migrated automatically into SQLite and is searchable.
    const lib0 = await asJson(await request('/api/library'));
    assert.equal(lib0.items.length, 1);
    assert.equal(lib0.items[0].id, legacyId);
    const legacySearch = await asJson(await request('/api/search?q=' + encodeURIComponent('贪心算法')));
    assert.ok(legacySearch.results.some(r => r.materialId === legacyId), 'Legacy video should be indexed in FTS5');

    // 2. Upload Markdown notes + PDF讲义 under specific courses.
    const algoMd = `# 第1章 复杂度分析
时间复杂度用于衡量算法运行规模增长趋势。

# 第2章 动态规划（Dynamic Programming）
动态规划通过把原问题分解为**重叠子问题**并记录状态转移方程来求解最优解。

## 2.1 与贪心算法的对比
贪心策略每步选当前最优，而 DP 会保存子问题状态以便全局最优。
`;
    const md1 = await asJson(await upload('算法笔记.md', algoMd, '算法分析'), 201);
    assert.equal(md1.kind, 'markdown');
    assert.equal(md1.series, '算法分析');
    assert.equal(md1.sections, 3);

    // Duplicate upload detection via SHA-256.
    const mdDup = await asJson(await upload('算法笔记_副本.md', algoMd, '算法分析'), 201);
    assert.equal(mdDup.duplicateOf, md1.id);
    await asJson(await request(`/api/media/${mdDup.id}`, { method: 'DELETE' }));

    const probMd = `# 第1章 随机事件
样本空间与事件运算基础。

# 第2章 条件概率与独立性
如果事件 A 与事件 B 相互独立，则联合概率等于各自概率之积。多个事件同时发生的概率可以用乘法公式合起来计算。
`;
    const md2 = await asJson(await upload('概率论讲义.md', probMd, '概率论'), 201);

    const pdfDoc = await asJson(await upload(
      '算法教材.pdf',
      samplePdf([
        'Chapter 1 Complexity Analysis and Big-O notation',
        'Chapter 2 Greedy Algorithm vs Dynamic Programming overview'
      ]),
      '算法分析'
    ), 201);
    assert.equal(pdfDoc.pages, 2);

    // 3. Cross-file Chinese concept deduplication:
    // "动态规划" appears across legacy video (Dynamic Programming), md1 (动态规划/DP), and pdfDoc (Dynamic Programming)
    // and must resolve to ONE canonical concept spanning 3 materials.
    const conceptsRes = await asJson(await request('/api/concepts'));
    const dpConcepts = conceptsRes.concepts.filter(c => c.canonicalName === '动态规划');
    assert.equal(dpConcepts.length, 1);
    assert.equal(dpConcepts[0].materialCount, 3);

    const greedyConcepts = conceptsRes.concepts.filter(c => c.canonicalName === '贪心算法');
    assert.equal(greedyConcepts.length, 1);
    assert.equal(greedyConcepts[0].materialCount, 3);

    // 4. Cross-language alias search: query "DP" hits Chinese + English chunks across PDF, Video, and Markdown.
    const dpSearch = await asJson(await request('/api/search?q=DP'));
    assert.ok(dpSearch.matchedConcepts.includes('动态规划'));
    const hitMaterials = new Set(dpSearch.results.map(r => r.materialId));
    assert.ok(hitMaterials.has(md1.id));
    assert.ok(hitMaterials.has(pdfDoc.id));
    assert.ok(hitMaterials.has(legacyId));

    // 5. Dynamic concept alias registration & merging.
    const merged = await asJson(await post('/api/concepts/alias', {
      canonicalName: '重叠子问题',
      alias: 'Overlapping Subproblems'
    }));
    assert.ok(merged.aliases.includes('Overlapping Subproblems'));
    const aliasSearch = await asJson(await request('/api/search?q=' + encodeURIComponent('Overlapping Subproblems')));
    assert.ok(aliasSearch.results.some(r => r.materialId === md1.id));

    // 6. Chapter disambiguation across multiple textbooks vs scoped by course.
    const ch2All = await asJson(await request('/api/search?q=' + encodeURIComponent('学第二章')));
    assert.ok(ch2All.disambiguation, 'Should detect Chapter 2 ambiguity across multiple textbooks');
    assert.ok(ch2All.disambiguation.materials.length >= 2);

    const ch2Prob = await asJson(await request('/api/search?q=' + encodeURIComponent('第二章') + '&series=' + encodeURIComponent('概率论')));
    assert.equal(ch2Prob.disambiguation, null);
    assert.equal(ch2Prob.results[0].materialId, md2.id);

    // 7. Colloquial query recall ("多个事件的概率合起来").
    const colloquial = await asJson(await request('/api/search?q=' + encodeURIComponent('我不会把多个事件的概率合起来')));
    assert.ok(colloquial.results.some(r => r.materialId === md2.id));

    // 8. Chunks, Markdown content preview & tutor Q&A on Markdown section.
    const chunks = await asJson(await request(`/api/media/${md1.id}/chunks`));
    assert.equal(chunks.chunks.length, 3);
    const mdContent = await asJson(await request(`/api/media/${md1.id}/content?section=${encodeURIComponent(chunks.chunks[1].section)}`));
    assert.match(mdContent.section.text, /重叠子问题/);
    const mdAsk = await asJson(await post('/api/ask', {
      id: md1.id,
      section: chunks.chunks[1].section,
      question: '为什么要记录状态转移方程？'
    }));
    assert.match(mdAsk.answer, /动态规划/);

    // 9. Multi-material /api/plan fusing SQLite concept-alias search (> 6 files & > 24 chunks).
    const allIds = [legacyId, md1.id, md2.id, pdfDoc.id];
    for (let k = 1; k <= 7; k++) {
      const filler = Array.from({ length: 4 }, (_, j) => `# 模块 ${k}.${j + 1} 计算机网络主题${k}_${j}\n讲解协议帧结构与路由转发细节 ${k}-${j}。`).join('\n\n');
      const added = await asJson(await upload(`扩展讲义_${k}.md`, filler, '计算机网络'), 201);
      allIds.push(added.id);
    }
    const largePlan = await asJson(await post('/api/plan', {
      ids: allIds,
      goal: '理解 DP 状态转移以及与贪心策略的区别',
      profile: '大二学生，会基础递归'
    }));
    assert.ok(largePlan.steps.length >= 1);
    assert.ok([md1.id, pdfDoc.id, legacyId].includes(largePlan.steps[0].id));

    // 10. PATCH series metadata & restart server to verify full SQLite persistence.
    const patched = await asJson(await request(`/api/media/${pdfDoc.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ series: '算法核心' })
    }));
    assert.equal(patched.series, '算法核心');

    await new Promise(resolve => server.close(resolve));
    base = await boot();
    const libAfter = await asJson(await request('/api/library'));
    assert.equal(libAfter.items.length, 11);
    assert.equal(libAfter.items.find(i => i.id === pdfDoc.id).series, '算法核心');
    const searchAfter = await asJson(await request('/api/search?q=' + encodeURIComponent('动态规划')));
    assert.ok(searchAfter.results.length >= 2);
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});
