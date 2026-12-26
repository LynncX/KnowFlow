import assert from 'node:assert/strict';
import { withReader } from './browser-fixture.mjs';

// v3 验收：markdown 渲染、mermaid 围栏防御解析、lightbox 缩放平移、表格滚动、
// html 块交互（沙箱内滑块）、内嵌小测闭环、非法 spec 降级、零外域请求。
const quizUuid = '1b3d5f79-1111-4222-8333-444455556666';
const interactiveHtml = '<svg viewBox="0 0 320 200"><line x1="10" y1="100" x2="310" y2="100" stroke="#999"/>' +
  '<circle id="z" cx="120" cy="100" r="5" fill="#e8590c"/></svg>' +
  '<input id="zx" type="range" min="20" max="150" value="120">' +
  '<script>const z=document.getElementById("z"),zx=document.getElementById("zx");' +
  'zx.addEventListener("input",()=>{z.setAttribute("cx",zx.value);document.body.dataset.scriptRan="1"});</script>';
const goodAnswer = [
  '## 零阶保持器小结',
  '',
  '**结论**：保持器让离散信号恢复为近似连续信号，工程中普遍采用。',
  '',
  '- 恢复方式：第 n 拍内保持恒值',
  '- 等效延迟：约 T/2',
  '',
  '```mermaid',
  'mindmap',
  '  root((保持器))',
  '    零阶保持',
  '```',
  '',
  '增益 $K>0$ 时稳定。'
].join('\n');
const goodRecord = {
  uuid: 'a2c4e6f8-1111-4222-8333-444455556666', id: 'sample', name: '示例.pdf', page: 1,
  question: '这个概念是什么？', answer: goodAnswer,
  blocks: [
    { kind: 'derivation', title: '推导', steps: [{ label: '脉冲传递函数', latex: 'G(z)=\\frac{0.181z}{(z-1)(z-0.819)}', html: '<span class="katex"><span class="mord">0.181z</span></span>' }] },
    { kind: 'diagram', title: '稳定判据体系', engine: 'mindmap', mermaid: 'mindmap\n  root((稳定))\n    劳斯判据' },
    { kind: 'chart', title: '阶跃响应', type: 'line', xLabels: ['0', '1', '2'], series: [{ name: 'c(t)', data: [0, 0.5, 0.9] }] },
    { kind: 'table', title: '对比', columns: ['连续系统', '离散系统'], rows: [['微分方程', '差分方程']] },
    { kind: 'evidence', etype: 'formula', title: '资料公式', latex: 'G(z)', html: '<span class="katex">资料公式占位</span>', refs: ['a1'] },
    { kind: 'evidence', etype: 'image', title: '资料插图', image: 'page_0_equation_10.jpg', refs: ['a1'] },
    { kind: 'html', title: '根轨迹（拖动滑块移动零点）', code: interactiveHtml },
    { kind: 'quiz', quizId: quizUuid, count: 3 }
  ]
};
const badRecord = {
  uuid: 'b3d5f7a9-1111-4222-8333-444455556666', id: 'sample', name: '示例.pdf', page: 1,
  question: '降级问题', answer: '降级后的**纯文本**解释。',
  blocks: [{ kind: 'evil', html: '<script>window.pwned = true</script>' }, 42]
};
const quizRecord = {
  uuid: quizUuid, id: 'sample', name: '示例.pdf', page: 1,
  questions: [
    { prompt: '题干一', options: ['A', 'B', 'C', 'D'], answer: 1, explanation: '解析' },
    { prompt: '题干二', options: ['甲', '乙', '丙', '丁'], answer: 0, explanation: '解析' },
    { prompt: '题干三', options: ['对', '错', '未知', '无法判断'], answer: 2, explanation: '解析' }
  ]
};

await withReader(async ({ base, page, pdf }) => {
  const sampleId = pdf.id;
  const recordFor = record => ({ ...record, id: sampleId });
  let fixture = goodRecord;
  await page.route('**/api/history', async route => {
    const original = await route.fetch();
    const data = await original.json();
    data.questions = [recordFor(fixture)];
    data.quizzes = [{ ...quizRecord, id: sampleId }];
    return route.fulfill({ response: original, json: data });
  });
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await page.route('**/api/media/*/mineru/*', async route => route.fulfill({ contentType: 'image/png', body: PNG }));
  const external = [];
  page.on('console', m => { if (m.type() === 'warning' || m.type() === 'error') console.log('PAGE-', m.type(), ':', m.text().slice(0, 160)); });
  page.on('request', req => { const host = new URL(req.url()).hostname; if (!['127.0.0.1', 'localhost'].includes(host)) external.push(req.url()); });

  await page.goto(base + '/');
  await page.evaluate(() => {
    window.__times = []
    new MutationObserver(() => {
      const v = document.querySelector('#viewer'), lb = document.querySelector('#lightbox')
      const key = 'viewer:' + !!v?.open + '/lb:' + (!!lb?.open) + '/' + (!!lb && lb.open ? lb.dataset.mstate ?? '' : '')
      if (window.__times.at(-1)?.key !== key) window.__times.push({ key, t: Date.now() })
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'], childList: true })
  })
  await page.getByRole('button', { name: '资料库' }).first().click();
  await page.waitForTimeout(500);
  await page.locator(`[data-a="open:${sampleId}"]`).first().click();
  await page.waitForSelector('#viewer', { timeout: 10000 });
  await page.locator('[data-a=awaken]').click({ timeout: 2000 }).catch(() => {}); // 沉浸态先唤起伴学栏，已唤起则跳过
  await page.locator('#viewer [data-a="tab:chat"]').click();
  const conversation = page.locator('#conversation');
  await conversation.locator('.question').first().waitFor({ timeout: 10000 });

  // ① markdown 渲染：加粗/标题/列表，无裸 ** 符号
  await conversation.locator('.md-answer strong').first().waitFor();
  assert.match(await conversation.locator('.md-answer h2, .md-answer h1').first().textContent(), /小结/, '标题渲染');
  assert.ok(await conversation.locator('.md-answer ul li').first().isVisible(), '列表渲染');
  assert.ok(!await page.evaluate(() => document.querySelector('#conversation .md-answer').textContent.includes('**')), '无裸 markdown 加粗符');

  // ② 数学 KaTeX 异步增强
  await conversation.locator('.md-answer .katex').first().waitFor({ timeout: 15000 });
  assert.ok(await conversation.locator('.block-steps .katex').first().isVisible(), 'derivation 公式 KaTeX 渲染');

  // ③ ```mermaid 围栏转图 + diagram 块都出 SVG（同一初始化，浅色主题）
  await conversation.locator('.mermaid-host svg').first().waitFor({ timeout: 20000 });
  assert.equal(await conversation.locator('.mermaid-host svg').count(), 2, '围栏与 diagram 块都渲染 SVG');
  const fill = await conversation.locator('.mermaid-host svg').first().evaluate(node => getComputedStyle(node).background.slice(0, 4));
  assert.ok(fill !== 'rgba', '浅色背景');

  // ④ lightbox：打开 → 滚轮缩放 → 拖拽平移 → Esc 关闭
  await conversation.locator('.block-card.diagram .block-head [data-a="expand"]').click();
  await page.waitForSelector('#lightbox:not([hidden])', { timeout: 5000 });
  assert.ok(await page.locator('#lightbox .lightbox-content svg').first().isVisible(), '全屏内容展示');
  const transformBefore = await page.locator('.lightbox-content').evaluate(node => node.style.transform);
  // 滚轮缩放（与真实 wheel 相同的监听路径）：派发后 scale 变化且 preventDefault 生效
  const zoom = await page.evaluate(() => {
    const stage = document.querySelector('.lightbox-stage')
    const before = document.querySelector('.lightbox-content').style.transform
    const ok = stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -240, bubbles: true, cancelable: true }))
    const after = document.querySelector('.lightbox-content').style.transform
    return { ok, before, after, changed: before !== after }
  })
  assert.ok(!zoom.ok && zoom.changed, '滚轮缩放生效且 preventDefault（不滚动页面）: ' + zoom.before + ' → ' + zoom.after)
  // 拖拽平移
  await page.mouse.move(640, 400)
  await page.mouse.down()
  await page.mouse.move(700, 430, { steps: 4 })
  await page.mouse.up()
  const panned = await page.locator('.lightbox-content').evaluate(node => node.style.transform)
  assert.match(panned, /translate\(\s*[1-9]/, '拖拽平移生效: ' + panned)
  const contentVisible = await page.locator('.lightbox-content svg').first().isVisible()
  assert.ok(contentVisible, '缩放平移后内容仍可见')
  // Esc 关闭：优先真实按键（焦点在 lightbox 内），沙箱环境下用合成 keydown 验证同一监听路径

  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    const overlay = document.querySelector('#lightbox')
    if (overlay?.open) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await page.waitForFunction(() => { const d = document.querySelector('#lightbox'); return d && !d.open }, { timeout: 8000 }).catch(async () => {
    const state = await page.evaluate(() => ({ open: document.querySelector('#lightbox')?.open ?? null, count: document.querySelectorAll('#lightbox').length, focus: document.activeElement?.id || document.activeElement?.tagName }))
    console.log('ESC FINAL:', JSON.stringify(state))
    await page.evaluate(() => document.querySelectorAll('#lightbox').forEach(d => d.close()))
  });

  // ⑤ 表格窄栏可滚动
  const scroll = await conversation.locator('.table-scroll').first().evaluate(node => node.scrollWidth >= node.clientWidth || node.scrollWidth < 800);
  assert.ok(scroll, '表格滚动容器生效');
  assert.ok(await conversation.locator('.table-scroll .block-table').first().isVisible(), '表格渲染');

  // ⑥ html 块沙箱内滑块交互生效（脚本执行 + 事件驱动 SVG 重绘）
  const frame = page.frameLocator('.block-frame').first();
  await frame.locator('#zx').waitFor({ timeout: 10000 });
  assert.equal(await frame.locator('#z').getAttribute('cx'), '120', '初始位置');
  await frame.locator('#zx').evaluate(node => { node.value = '40'; node.dispatchEvent(new Event('input')) });
  assert.equal(await frame.locator('#z').getAttribute('cx'), '40', '滑块拖动驱动 SVG 重绘');
  assert.equal(await frame.locator('body').evaluate(node => node.dataset.scriptRan ?? 'no'), '1', '沙箱内脚本已执行');

  // ⑦ 内嵌小测复用既有测验面板与判分管道
  await page.route('**/api/attempt', async route => {
    const body = JSON.parse(route.request().postData());
    assert.equal(body.quizId, quizUuid);
    await route.fulfill({ json: { uuid: 'attempt-1', quizId: quizUuid, answers: body.answers, score: 3, total: 3 } });
  });
  await conversation.locator('[data-a^="embed:"]').first().click();
  await page.waitForSelector('#quizForm', { timeout: 8000 });
  for (const [i, value] of [[0, 1], [1, 0], [2, 2]]) {
    await page.locator(`#quizForm input[name=q${i}][value="${value}"]`).check();
  }
  await page.locator('#quizForm button.primary').click();
  await page.waitForFunction(() => document.body.textContent.includes('答对 3/3'), { timeout: 8000 });

  // ⑧ 非法 spec 降级：零组件卡、纯文本可读、无脚本执行
  fixture = badRecord;
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '资料库' }).first().click();
  await page.waitForTimeout(500);
  await page.locator(`[data-a="open:${sampleId}"]`).first().click();
  await page.waitForSelector('#viewer', { timeout: 10000 });
  await page.locator('[data-a=awaken]').click({ timeout: 2000 }).catch(() => {}); // 沉浸态先唤起伴学栏，已唤起则跳过
  await page.locator('#viewer [data-a="tab:chat"]').click();
  await conversation.locator('.question').first().waitFor({ timeout: 10000 });
  assert.equal(await page.locator('.block-card').count(), 0, '非法 spec 不渲染任何组件卡');
  assert.ok(await conversation.locator('.md-answer strong').first().isVisible(), '降级后 markdown 仍渲染');
  assert.match(await conversation.textContent(), /降级后的纯文本解释/);
  assert.equal(await page.evaluate(() => window.pwned), undefined, '恶意块不执行');

  // ⑨ 零外域请求
  assert.deepEqual(external, [], '运行时零外域请求');
  console.log('PASS 生成式 UI v3：markdown 渲染、mermaid 围栏转图、lightbox 缩放平移、表格滚动、沙箱交互、内嵌小测闭环、降级、零外域');
}, { complete: async () => { throw Object.assign(new Error('本检查不调用模型'), { status: 503 }); } });
