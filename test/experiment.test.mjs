import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { makeServer } from '../server.mjs';
import { checkExperiment } from '../legacy/experiment.mjs';

const PIXEL = Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2gAMAwEAAhEDEQA/AFQAA//Z', 'base64');

function sampleCode(domain) {
  return '<style>body{font:14px sans-serif}svg{width:100%;height:200px}</style><svg viewBox="0 0 300 200"><rect id="bar" x="20" y="80" width="30" height="100" fill="#5b4bdb"/></svg><input id="k" type="range" min="0" max="10" value="1"><output id="out">1</output><button id="reset">重置</button><script>const k=document.getElementById("k"),out=document.getElementById("out"),bar=document.getElementById("bar");k.addEventListener("input",()=>{out.textContent=k.value;bar.setAttribute("height",20+Number(k.value)*15)});document.getElementById("reset").addEventListener("click",()=>{k.value=1;k.dispatchEvent(new Event("input"))});<\/script><!-- ' + domain + ' -->';
}

function fixture(label) {
  return {
    title: label + '实验', task: '拖动滑块并观察图形变化，再点击重置。', assumptions: '数值为教学示例假设，非原图精确测量。',
    prediction: { question: '参数增大后会怎样？', options: ['增大', '不变'], correctIndex: 0, explanation: '拖动后可观察对应量增大。' },
    block: { type: 'html', title: label + '演示', code: sampleCode(label), height: 460 }
  };
}

test('checkExperiment 严格校验字段、预测索引与 HTML 红线', () => {
  assert.ok(checkExperiment(fixture('根轨迹')));
  assert.equal(checkExperiment({ ...fixture('x'), prediction: { ...fixture('x').prediction, correctIndex: 2 } }), null);
  assert.equal(checkExperiment({ ...fixture('x'), prediction: { ...fixture('x').prediction, options: ['只有一个'], correctIndex: 0 } }), null);
  assert.equal(checkExperiment({ ...fixture('x'), block: { ...fixture('x').block, code: '<svg></svg><script src="https://evil.test/a.js"><\/script>' } }), null);
  assert.equal(checkExperiment('普通文字'), null);
});

test('POST /api/experiment：跨学科证据、纯文字、文本拒绝与参数校验', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kf-exp-'));
  const id = randomUUID(), emptyId = randomUUID();
  const pageA = '根轨迹与闭环特征方程：极点随增益变化，形成轨迹并决定稳定性。'.repeat(4);
  const pageB = '选择排序每一轮在剩余区间寻找最小元素，并与当前位置交换完成升序排列。'.repeat(4);
  const pageC = '二项分布概率质量函数 P(X=k)=C(n,k)p^k(1-p)^(n-k)，表示 n 次独立试验成功次数。'.repeat(3);
  await mkdir(join(directory, id)); await mkdir(join(directory, emptyId));
  await copyFile(new URL('../public/selection-sort.pdf', import.meta.url), join(directory, id, 'source.pdf'));
  await writeFile(join(directory, id, 'meta.json'), JSON.stringify({ id, name: '跨学科讲义.pdf', ext: '.pdf', kind: 'pdf', pages: [pageA, pageB, pageC] }));
  await writeFile(join(directory, emptyId, 'meta.json'), JSON.stringify({ id: emptyId, name: '纯图空白文字页.pdf', ext: '.pdf', kind: 'pdf', pages: [''] }));
  const queue = [fixture('根轨迹'), fixture('选择排序'), fixture('二项分布')];
  const calls = [];
  const complete = async (instruction, payload, validate) => {
    calls.push({ instruction, payload });
    return validate(queue.shift());
  };
  let renders = 0;
  const server = await makeServer({ directory, complete, renderPage: async () => { renders++; return PIXEL; } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = async (payload, targetId = id) => {
    const response = await fetch(base + '/api/experiment', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: targetId, page: 1, ...payload }) });
    return { status: response.status, data: await response.json() };
  };
  try {
    const inputs = [
      { kind: 'figure', text: '图4-20 根轨迹图', bbox: [0.2, 0.3, 0.8, 0.8] },
      { kind: 'selection', text: '每一轮选出最小元素并交换' },
      { kind: 'formula', text: 'P(X=k)=C(n,k)p^k(1-p)^(n-k)', bbox: [0.1, 0.2, 0.9, 0.3] }
    ];
    for (let i = 0; i < 3; i++) {
      const page = i + 1, target = inputs[i];
      const result = await send({ page, target, textOnly: i === 2 });
      assert.equal(result.status, 200, JSON.stringify(result.data));
      assert.equal(result.data.block.type, 'html');
      assert.equal(result.data.block.kind, undefined);
      const sent = JSON.stringify(calls[i].payload);
      assert.ok(sent.includes(target.text), '模型请求含目标证据 ' + target.text);
      assert.ok(sent.includes(i === 0 ? '根轨迹与闭环特征方程' : i === 1 ? '选择排序每一轮' : '二项分布概率质量函数'));
    }
    assert.equal(renders, 2, '纯文字模式不渲染/发送页面图像');
    assert.ok(typeof calls[2].payload === 'string', '纯文字请求载荷为纯文本');

    // Insufficient in text-only mode -> structured 200, no model call.
    const beforeCalls = calls.length;
    const insufficient = await send({ textOnly: true, target: { kind: 'page' } }, emptyId);
    assert.equal(insufficient.status, 200);
    assert.match(insufficient.data.insufficient, /纯文字/);
    assert.equal(calls.length, beforeCalls);

    // Invalid inputs return 4xx before calling model.
    for (const target of [
      { kind: 'selection', text: 'x', bbox: [0.8, 0.1, 0.2, 0.5] },
      { kind: 'selection', text: 'x', bbox: [0, 0, 2, 1] },
      { kind: 'selection' },
      { kind: 'unknown', text: 'x' }
    ]) assert.equal((await send({ target })).status, 400);
    assert.equal((await send({ page: 0, target: { kind: 'page' } })).status, 400);
    assert.equal(calls.length, beforeCalls);

    // Model plain text / external link / invalid prediction -> explicit 502, never partial code.
    queue.push('这是一段普通回答', { ...fixture('外链'), block: { type: 'html', title: 'x', code: '<svg></svg><script src="https://example.com/x.js"><\/script>' } },
      { ...fixture('索引'), prediction: { question: 'q', options: ['a', 'b'], correctIndex: 5, explanation: 'e' } });
    for (let i = 0; i < 3; i++) {
      const result = await send({ target: { kind: 'page' } });
      assert.equal(result.status, 502);
      assert.ok(result.data.error && !result.data.block);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true, maxRetries: 4 });
  }
});
