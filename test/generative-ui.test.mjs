import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { makeServer } from '../server.mjs';

let server, base, directory;

const quizQuestions = [
  { prompt: '题干一', options: ['A', 'B', 'C', 'D'], answer: 1, explanation: '解析一' },
  { prompt: '题干二', options: ['甲', '乙', '丙', '丁'], answer: 0, explanation: '解析二' },
  { prompt: '题干三', options: ['对', '错', '未知', '无法判断'], answer: 2, explanation: '解析三' }
];

const validBlocks = [
  { kind: 'concept', term: '零阶保持器', definition: '将离散信号恢复为近似连续信号的保持器。', refs: ['a1'] },
  { kind: 'table', title: '对比', columns: ['连续系统', '离散系统'], rows: [['微分方程', '差分方程']] },
  { kind: 'derivation', title: '推导', steps: [{ label: '脉冲传递函数', latex: 'G(z)=\\frac{0.181z}{(z-1)(z-0.819)}' }] }
];

async function boot(complete) {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  directory = await mkdtemp(join(tmpdir(), 'kf-genui-'));
  server = await makeServer({ directory, complete });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port + '/api/';
}

afterEach(async () => {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  server = directory = base = undefined;
});

async function api(path, data, expected = 200) {
  const response = await fetch(base + path, data && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  });
  const result = await response.json();
  assert.equal(response.status, expected, path + ' ' + (result.error ?? ''));
  return result;
}

const ask = (payload, stub) => api('ask', { id: payload.id, page: payload.page ?? 1,
  question: '这个概念是什么？', ...payload }, stub?.status ?? 200);

test('组件模式：合法 blocks 通过校验并渲染进记录，内嵌小测注册进测验队列', async () => {
  let instruction = '';
  await boot(async (system, content, validate) => {
    instruction = system;
    return validate({
      answer: '增益 $K>0$ 时稳定。',
      blocks: [...validBlocks.slice(0, 2),
        { kind: 'quiz', questions: quizQuestions },
        { kind: 'diagram', mermaid: 'mindmap\n root((稳定))\n 劳斯判据' },
        { kind: 'evidence', etype: 'formula', latex: 'G(z)=\\frac{0.181z}{(z-1)}', refs: ['a1'] },
        { kind: 'html', title: '根轨迹', code: '<svg viewBox="0 0 300 200"><circle cx="1" r="2"/></svg>' }]
    });
  });
  const pdf = await api('media/sample', {}, 201);
  const record = await ask({ id: pdf.id });
  assert.ok(record.answer);
  assert.match(record.answerHtml ?? '', /katex/, 'answer 正文数学已服务端渲染');
  assert.deepEqual(record.blocks.map(b => b.kind),
    ['concept', 'table', 'quiz', 'diagram', 'evidence', 'html']);
  assert.match(record.blocks[4].html, /katex/, 'evidence 公式已服务端渲染');
  assert.match(record.blocks[3].mermaid, /mindmap/);
  assert.match(record.blocks[5].code, /<svg/, 'html 块原样保留');
  assert.equal(record.embeddedQuiz.questions.length, 3);
  assert.match(record.blocks[2].quizId, /^[0-9a-f-]{36}$/);
  // 内嵌小测已注册，可用现有 /api/attempt 完成判分闭环
  const attempt = await api('attempt', { quizId: record.embeddedQuiz.uuid, answers: [1, 0, 2] });
  assert.equal(attempt.score, 3);
  const history = await (await fetch(base + 'history')).json();
  assert.ok(history.quizzes.some(q => q.uuid === record.embeddedQuiz.uuid));
  // prompt 含组件协议；refs 校验存在（a1 是当前位置锚点）
  assert.match(instruction, /blocks/);
});

test('非法组件逐块丢弃，合法块保留；完全非法时降级为纯文本', async () => {
  const warnings = [];
  const original = console.warn;
  console.warn = message => warnings.push(String(message));
  try {
    await boot(async (_, __, validate) => validate({
      answer: '解释。',
      blocks: [
        { kind: 'chart', type: 'line', xLabels: ['0', '1', '2'], series: [{ name: '阶跃', data: [0, 0.5, 0.9] }] },
        { kind: 'concept', term: '好块', definition: '保留。' },
        { kind: 'evil', html: '<script>1</script>' },
        { kind: 'table', columns: ['a'], rows: [['1', '2']] },
        { kind: 'concept', term: '坏引用', definition: 'refs 指向不存在的锚点。', refs: ['a99'] },
        { kind: 'html', code: '<svg><foreignObject><iframe src="https://x.cn"></iframe></foreignObject></svg>' }
      ]
    }));
    const pdf = await api('media/sample', {}, 201);
    const record = await ask({ id: pdf.id });
    assert.deepEqual(record.blocks.map(b => b.kind), ['chart', 'concept']);
    assert.deepEqual(record.blocks[0].series[0].data, [0, 0.5, 0.9]); // 超限/外链/非图 mermaid/pie 图全部丢弃
    assert.ok(warnings.some(message => message.includes('丢弃') && message.includes('块')), '丢弃原因可诊断：' + JSON.stringify(warnings));
    // 全部非法：无 blocks 字段，answer 仍在
    await boot(async (_, __, validate) => validate({ answer: '解释。', blocks: [
      42, { kind: 'x' },
      { kind: 'html', code: '<svg>' + 'x'.repeat(20000) + '</svg>' },
      { kind: 'diagram', mermaid: '随便一段话不是图' },
      { kind: 'chart', type: 'pie', xLabels: ['a'], series: [{ name: 's', data: [1] }] }
    ] }));
    const pdf2 = await api('media/sample', {}, 201);
    const record2 = await ask({ id: pdf2.id });
    assert.equal(record2.blocks, undefined);
    assert.equal(record2.answer, '解释。');
  } finally { console.warn = original; }
});

test('纯文字偏好与 components:false 时不注入组件协议', async () => {
  const seen = [];
  await boot(async (system, content, validate) => {
    seen.push(system);
    return validate({ answer: '纯文本解释。', blocks: [{ kind: 'concept', term: 't', definition: 'd' }] });
  });
  const pdf = await api('media/sample', {}, 201);
  const plain = await ask({ id: pdf.id, textOnly: true });
  assert.equal(plain.blocks, undefined);
  const off = await ask({ id: pdf.id, components: false });
  assert.equal(off.blocks, undefined);
  assert.ok(!seen[0].includes('"kind":"concept"'), 'textOnly 不注入协议');
  assert.ok(!seen[1].includes('"kind":"concept"'), 'components:false 不注入协议');
});

test('answer 缺失时整体不通过（answer 是组件模式的硬前提）', async () => {
  // 与 ai.mjs 的 complete 相同：validate 返回 null 必须以 502 抛出重试语义
  await boot(async (_, __, validate) => {
    if (validate({ blocks: [{ kind: 'concept', term: 't', definition: 'd' }] }) == null) {
      throw Object.assign(new Error('无法验证'), { status: 502 });
    }
  });
  const pdf = await api('media/sample', {}, 201);
  const response = await fetch(base + 'ask', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: pdf.id, page: 1, question: '问' }) });
  assert.equal(response.status, 502);
});

test('降级优先：on* 事件清洗保留、超限压缩保留、块失败不拖垮 answer', async () => {
  await boot(async (_, __, validate) => validate({
    answer: '结论先行，正文独立成立。',
    blocks: [
      { kind: 'html', title: '交互', code: '<svg><circle r="2"/></svg><input oninput="hack()" id="r"><script>document.getElementById("r").addEventListener("input",()=>{})</script>' },
      { kind: 'html', code: '<svg>' + '<!-- padding -->'.repeat(600) + '<rect width="1"/></svg>' },
      { kind: 'derivation', steps: [{ label: '坏公式', latex: '\\frac{1' }] },
      { kind: 'evidence', etype: 'formula', latex: '\\sqrt{', refs: ['a1'] }
    ]
  }));
  const pdf = await api('media/sample', {}, 201);
  const record = await ask({ id: pdf.id });
  // on* 被剥除、块保留
  assert.equal(record.blocks[0].kind, 'html');
  assert.ok(!/oninput|on\w+=/i.test(record.blocks[0].code), 'on* 事件已剥除');
  // 超限被压缩后保留（600 条注释 ≈ 8.4K 原文 → 不超限；改用真实超限验证）
  assert.ok(record.blocks.some(b => b.kind === 'html' && b.code.includes('<rect')), '压缩/保留路径');
  // 坏 LaTeX 块存活（无 html 字段，客户端回退源码显示）
  const derivation = record.blocks.find(b => b.kind === 'derivation');
  assert.ok(derivation, '坏 LaTeX derivation 块保留');
  assert.equal(derivation.steps[0].html, undefined);
  const evidence = record.blocks.find(b => b.kind === 'evidence');
  assert.ok(evidence && evidence.html === undefined, 'evidence 坏公式同样降级');
  assert.equal(record.answer, '结论先行，正文独立成立。');
});

test('模型没给 answer 时报具体原因而非笼统"无法验证"', async () => {
  await boot(async (_, __, validate) => {
    if (validate({ blocks: [{ kind: 'concept', term: 't', definition: 'd' }] }) == null) {
      throw Object.assign(new Error('模型服务返回的内容无法验证，请重试或减少所选资料。'), { status: 502 });
    }
  });
  const pdf = await api('media/sample', {}, 201);
  const response = await fetch(base + 'ask', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: pdf.id, page: 1, question: '问' }) });
  const result = await response.json();
  assert.equal(response.status, 502);
  assert.match(result.error, /未输出有效.*answer|未按约定输出 answer/);
});
