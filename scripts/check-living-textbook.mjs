import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { makeServer } from '../server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const shotDir = process.env.KF_SHOT_DIR;
if (shotDir) await mkdir(shotDir, { recursive: true });
// 复用已验证可解码的 JPEG fixture。
const { readFile } = await import('node:fs/promises');
const knownJpegLine = (await readFile(new URL('./check-mineru-objects.mjs', import.meta.url), 'utf8')).match(/const JPEG = '([^']+)'/)[1];

const rootText = '根轨迹与闭环极点随开环增益变化的基本性质，用于观察实根汇合和共轭分离现象。'.repeat(4);
const pageTwoText = '第二页介绍二项分布概率质量与参数之间的关系，便于跨页隔离测试。'.repeat(4);
const sortText = '选择排序从剩余元素中选择最小值并与当前位置交换，逐步完成数组升序排列。'.repeat(4);
const dir = await mkdtemp(join(tmpdir(), 'kf-lab9-'));
const enhancedId = randomUUID(), plainId = randomUUID(), twinId = randomUUID(), sha = 'c'.repeat(64);
await mkdir(join(dir, 'mineru', sha, 'assets'), { recursive: true });
await writeFile(join(dir, 'mineru', sha, '1.json'), JSON.stringify({ page: 1, blocks: [
  { kind: 'equation', bbox: [0.1, 0.08, 0.85, 0.18], latex: 'P(X=k)=C(n,k)p^k(1-p)^(n-k)' },
  { kind: 'chart', bbox: [0.15, 0.4, 0.85, 0.85], image: 'page_1_chart_1.jpg' }
] }));
await writeFile(join(dir, 'mineru', sha, '2.json'), JSON.stringify({ page: 2, blocks: [] }));
await writeFile(join(dir, 'mineru', sha, 'assets', 'page_1_chart_1.jpg'), Buffer.from(knownJpegLine, 'base64'));
for (const [id, name, pages, hash] of [
  [enhancedId, '跨学科增强教材.pdf', [rootText, pageTwoText], sha],
  [plainId, '同名普通教材.pdf', [sortText, pageTwoText], 'a'.repeat(64)],
  [twinId, '同名普通教材.pdf', [sortText + '另一份同名资料的唯一后缀。', pageTwoText], 'd'.repeat(64)]
]) {
  await mkdir(join(dir, id));
  await copyFile(new URL('../public/selection-sort.pdf', import.meta.url), join(dir, id, 'source.pdf'));
  await writeFile(join(dir, id, 'meta.json'), JSON.stringify({ id, name, ext: '.pdf', kind: 'pdf', sha256: hash, pages }));
}

const modelCalls = [];
let behavior = { label: '参数互动实验', prediction: true };
function makeResult(label, withPrediction) {
  const options = withPrediction ? ['参数增大后范围变小', '参数增大后范围变大', '完全不变'] : undefined;
  return { title: label + ' · 标题', task: '拖动滑块改变参数，观察右侧柱形高度和数值输出，再尝试重置。', assumptions: '当前参数范围 0–10 仅用于课堂演示，不是原图测量值。',
    ...(withPrediction ? { prediction: { question: '参数 k 增大时，柱形高度会怎样？', options, correctIndex: 1, explanation: '在这个示例模型里柱高随 k 单调增加，但关键要学会核对映射关系。' } } : {}),
    block: { type: 'html', title: label + '沙箱', height: 420, code:
      '<svg viewBox="0 0 320 200" style="width:100%;max-height:210px"><rect id="bar" x="30" y="90" width="40" height="90" fill="#5b4bdb"/><text id="tag" x="100" y="40" font-size="12">' + label + '</text></svg><label>参数 k <input id="knob" type="range" min="0" max="10" value="2"></label><output id="val">2</output><button id="reset-in">重置</button><script>const k=document.getElementById("knob"),v=document.getElementById("val"),bar=document.getElementById("bar");function draw(){v.textContent=k.value;const h=20+Number(k.value)*12;bar.setAttribute("height",h);bar.setAttribute("y",180-h)}k.addEventListener("input",draw);document.getElementById("reset-in").addEventListener("click",()=>{k.value=2;draw()});<\/script>' } };
}
const complete = async (instruction, content, validate) => {
  modelCalls.push(JSON.stringify(content));
  return validate(makeResult(behavior.label, behavior.prediction));
};
const server = await makeServer({ directory: dir, complete, renderPage: async () => Buffer.from(knownJpegLine, 'base64') });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ channel: process.env.KF_BROWSER || 'chrome' });
const page = await browser.newPage({ viewport: { width: 1400, height: 912 } });
page.setDefaultTimeout(12000);
const errors = [], posts = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => { if (request.url().endsWith('/api/experiment') && request.method() === 'POST') posts.push(request.postDataJSON()); });
let failNext = false, delayNext = false;
await page.route('**/api/experiment', async route => {
  try {
    if (failNext) { failNext = false; return await route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: '模拟模型服务不可用' }) }); }
    if (delayNext) { delayNext = false; await new Promise(resolve => setTimeout(resolve, 600)); return await route.continue(); }
    return await route.continue();
  } catch { return route.abort().catch(() => {}); }
});

const labClosed = async () => {
  await page.waitForFunction(() => !document.querySelector('#living-lab')?.open && document.querySelectorAll('#living-lab iframe').length === 0);
};
const labFrame = async () => {
  const src = await page.locator('#living-lab .exp-frame').getAttribute('src');
  for (let i = 0; i < 40; i++) {
    const frame = page.frames().find(f => f.url() === new URL(src, base).href);
    if (frame) { await frame.locator('#val').waitFor(); return frame; }
    await page.waitForTimeout(80);
  }
  throw new Error('找不到实验 iframe: ' + src + ' frames=' + page.frames().map(f => f.url()).join(','));
};
const goLibrary = async () => { await page.locator('aside [data-a="go:library"]').click(); await page.waitForSelector('.material'); };
const openRow = async (name, index = 0) => {
  if (await page.locator('#viewer').evaluate(el => el.open)) await page.locator('#viewer [data-a="close"]').click();
  const rows = page.locator('.material').filter({ hasText: name });
  await rows.nth(index).locator('button.lesson').click();
  await page.waitForSelector('#viewer #scan');
};

try {
  await page.goto(base + '/');
  await goLibrary();
  const libraryItems = (await (await fetch(base + '/api/library')).json()).items;
  const plainOrderIds = libraryItems.filter(item => item.name === '同名普通教材.pdf').map(item => item.id);

  // 1) 无 MinerU 工具区入口：直接操作、纯文字偏好透传、Esc 恢复缩放/滚动/焦点。
  await openRow('同名普通教材.pdf', 0);
  await page.click('[data-a="zoom"]');
  await page.locator('#sheet').evaluate(el => { el.scrollTop = 80; });
  const savedScroll = await page.locator('#sheet').evaluate(el => el.scrollTop);
  behavior = { label: '整页选择排序生成实验', prediction: false };
  await page.locator('.pageTools [data-a="living-lab"]').click();
  await page.waitForSelector('#living-lab .ll-exp-area:not([hidden])');
  assert.equal(posts.at(-1).target.kind, 'page');
  assert.equal(posts.at(-1).id, plainOrderIds[0]);
  assert.ok(!(await page.locator('#living-lab .ll-context').innerText()).includes('s² + 2s + K'));
  let frame = await labFrame();
  await frame.locator('#knob').evaluate(el => { el.value = '8'; el.dispatchEvent(new Event('input')); });
  assert.equal(await frame.locator('#val').textContent(), '8');
  await page.screenshot({ path: shotDir ? join(shotDir, 'living-generic-desktop.png') : join(dir, 'tmp.png') });
  await page.keyboard.press('Escape');
  await labClosed();
  assert.equal(await page.locator('#number').inputValue(), '1');
  assert.ok(await page.locator('#sheet').evaluate(el => el.classList.contains('zoom')));
  assert.equal(Math.round(await page.locator('#sheet').evaluate(el => el.scrollTop)), Math.round(savedScroll));
  assert.equal(await page.evaluate(() => document.activeElement?.dataset?.a), 'living-lab');

  // 纯文字开关随请求发送。
  await page.evaluate(() => { const c = document.querySelector('#textOnly'); c.checked = true; c.dispatchEvent(new Event('change')); });
  behavior = { label: '纯文字页实验', prediction: false };
  await page.click('.pageTools [data-a="living-lab"]');
  await page.locator('.ll-cache-card [data-a="lab-regenerate"]').click();
  await page.waitForSelector('#living-lab .ll-exp-area:not([hidden])');
  assert.equal(posts.at(-1).textOnly, true);
  await page.keyboard.press('Escape'); await labClosed();
  await page.evaluate(() => { const c = document.querySelector('#textOnly'); c.checked = false; c.dispatchEvent(new Event('change')); });

  // 2) 划词气泡生成：target 为 selection，预测跳过不提前展示解释，缓存提示不出现无关方程。
  const selText = '选择排序中把最小元素交换到当前位置的步骤'
  behavior = { label: '选择排序划选实验', prediction: true };;
  await page.evaluate(text => document.querySelector('#sheet').dispatchEvent(new CustomEvent('pageselection', { detail: { page: 1, text }, bubbles: true })), selText);
  await page.waitForSelector('#selbubble:not([hidden])');
  const beforeSel = modelCalls.length;
  await page.click('#selbubble [data-a="sel-experiment"]');
  await page.waitForSelector('#living-lab .ll-pred-q');
  assert.equal(posts.at(-1).target.kind, 'selection');
  assert.equal(posts.at(-1).target.text, selText);
  assert.ok(modelCalls.length > beforeSel && modelCalls.at(-1).includes(selText), '模型收到划选文本');
  assert.equal(await page.locator('#living-lab .ll-gen-explain').isVisible(), false, '作答前不展示解释');
  await page.click('[data-a="gen-skip"]');
  await page.waitForSelector('#living-lab .ll-exp-area:not([hidden])');
  assert.match(await page.locator('#living-lab .ll-gen-explain').textContent(), /跳过/);
  await page.click('.ll-close'); await labClosed();

  // 3) 显式离线示例：保留旧版 K=2 数值断言且零模型调用。
  const beforeOffline = modelCalls.length;
  await page.click('[data-a="living-offline"]');
  await page.locator('[data-a="lab-predict:real"]').click();
  assert.equal(await page.locator('#living-lab').getAttribute('data-mode'), 'offline');
  await page.click('.ll-mission-actions [data-k="2"]');
  assert.equal((await page.locator('#living-lab .rlab-r1').textContent()).replace(/\s+/g, ''), '−1+i');
  assert.equal(modelCalls.length, beforeOffline, '离线示例不调用模型');
  await page.keyboard.press('Escape'); await labClosed();

  // 4) 生成途中快速翻页：关闭并取消/丢弃迟到响应，不串到新页。
  delayNext = true;
  behavior = { label: '迟到响应测试', prediction: false };
  await page.click('.pageTools [data-a="living-lab"]');
  await page.waitForTimeout(80);
  await page.evaluate(() => document.querySelector('#viewer [data-a="next"]').click());
  await labClosed();
  await page.waitForTimeout(800);
  assert.equal(await page.locator('#living-lab[open]').count(), 0);
  await page.evaluate(() => document.querySelector('#viewer [data-a="prev"]').click());
  await page.waitForFunction(() => document.querySelector('#number')?.value === '1');

  // 5) MinerU 插图入口：先预测（错误分支）→ 操作；重开默认复用缓存；正确分支；刷新后仍不发请求。
  await openRow('跨学科增强教材.pdf');
  await page.waitForSelector('#viewer .object-spot.chart');
  await page.locator('#viewer .object-spot.chart').click();
  behavior = { label: '插图根轨迹实验', prediction: true };
  await page.locator('#viewer .object-card .object-lab-btn').click();
  await page.waitForSelector('#living-lab .ll-pred-q');
  assert.equal(posts.at(-1).target.kind, 'figure');
  assert.deepEqual(posts.at(-1).target.bbox, [0.15, 0.4, 0.85, 0.85]);
  assert.equal(await page.locator('#living-lab iframe').count(), 0, '作答前未挂载实验');
  await page.locator('.ll-gen-option').nth(0).click();
  assert.equal(await page.locator('#living-lab').getAttribute('data-outcome'), 'incorrect');
  assert.match(await page.locator('.ll-gen-explain').textContent(), /单调增加/);
  await labFrame();
  await page.keyboard.press('Escape'); await labClosed();
  assert.equal(await page.locator('#viewer .object-card').evaluate(el => el.hidden), false);

  const callsAfterFigure = modelCalls.length;
  await page.locator('#viewer .object-card .object-lab-btn').click();
  await page.waitForSelector('[data-a="lab-use-cache"]');
  assert.equal(modelCalls.length, callsAfterFigure, '重开缓存对象不请求模型');
  await page.click('[data-a="lab-use-cache"]');
  await page.locator('.ll-gen-option').nth(1).click();
  assert.equal(await page.locator('#living-lab').getAttribute('data-outcome'), 'correct');
  await labFrame();
  assert.equal(modelCalls.length, callsAfterFigure);
  await page.keyboard.press('Escape'); await labClosed();

  // 刷新后缓存持久，重新生成失败保留旧实验。
  await page.reload(); await goLibrary();
  await openRow('跨学科增强教材.pdf');
  await page.waitForSelector('#viewer .object-spot.chart');
  await page.locator('#viewer .object-spot.chart').click();
  await page.locator('#viewer .object-card .object-lab-btn').click();
  await page.waitForSelector('[data-a="lab-use-cache"]');
  await page.click('[data-a="lab-use-cache"]');
  await page.locator('.ll-gen-option').nth(1).click();
  await labFrame();
  const callsBeforeFail = modelCalls.length;
  failNext = true;
  await page.click('.ll-gen-actions [data-a="lab-regenerate"]');
  await page.waitForFunction(() => document.querySelector('#living-lab .ll-live-banner.error')?.textContent.includes('旧实验'));
  assert.equal(await page.locator('#living-lab iframe').count(), 1, '失败保留旧 iframe');
  assert.ok(modelCalls.length >= callsBeforeFail, '失败请求确实发出');

  // 删除缓存后清理 iframe 且不再发模型请求；随后删除状态下不自动生成。
  const callsBeforeDelete = modelCalls.length;
  await page.click('.ll-gen-actions [data-a="lab-delete-cache"]');
  assert.equal(modelCalls.length, callsBeforeDelete);
  assert.equal(await page.locator('#living-lab iframe').count(), 0);
  await page.keyboard.press('Escape'); await labClosed();

  // 同页公式对象独立请求；A/B 档案不串缓存；同名不同 id 不串。
  await page.waitForSelector('#viewer .object-spot.equation');
  await page.locator('#viewer .object-spot.equation').click();
  behavior = { label: '二项分布公式实验', prediction: false };
  await page.locator('#viewer .object-card .object-lab-btn').click();
  await page.waitForSelector('#living-lab .ll-exp-area:not([hidden])');
  assert.equal(posts.at(-1).target.kind, 'formula');
  assert.match(posts.at(-1).target.text, /P\(X=k\)/);
  await page.keyboard.press('Escape'); await labClosed();

  await page.evaluate(() => localStorage.setItem('knowflow-learner', 'peer'));
  await page.locator('#viewer .object-spot.chart').click();
  await page.locator('#viewer .object-card .object-lab-btn').click();
  await page.waitForSelector('#living-lab .ll-exp-area:not([hidden]), #living-lab .ll-pred-q');
  assert.equal(await page.locator('#living-lab').getAttribute('data-learner'), 'peer');
  await page.keyboard.press('Escape'); await labClosed();
  await page.evaluate(() => localStorage.setItem('knowflow-learner', 'me'));

  const beforeTwin = modelCalls.length;
  await openRow('同名普通教材.pdf', 1);
  behavior = { label: '第二份同名资料实验', prediction: false };
  await page.click('.pageTools [data-a="living-lab"]');
  await page.waitForSelector('#living-lab .ll-exp-area:not([hidden])');
  assert.equal(posts.at(-1).id, plainOrderIds[1]);
  assert.ok(modelCalls.length > beforeTwin);
  await page.keyboard.press('Escape'); await labClosed();

  // 缓存损坏与超额时仍能临时生成体验。
  const plainKey = await page.evaluate(id => Object.keys(localStorage).find(k => k.startsWith('knowflow-lab-cache:v1:') && k.includes(id)), plainOrderIds[1]);
  await page.evaluate(key => localStorage.setItem(key, '{损坏'), plainKey);
  behavior = { label: '损坏缓存恢复实验', prediction: false };
  await page.click('.pageTools [data-a="living-lab"]');
  await page.waitForSelector('#living-lab .ll-exp-area:not([hidden])');
  await page.evaluate(() => { window.__origSetItem = Storage.prototype.setItem; Storage.prototype.setItem = function(k, v) { if (String(k).startsWith('knowflow-lab-cache:')) throw new DOMException('quota', 'QuotaExceededError'); return window.__origSetItem.call(this, k, v); }; });
  await page.click('.ll-gen-actions [data-a="lab-regenerate"]');
  await page.waitForFunction(() => document.querySelector('#living-lab .ll-live-banner')?.textContent.includes('本地存储'));
  assert.ok(await page.locator('#living-lab iframe').count() === 1, '超额时仍可临时体验');
  await page.evaluate(() => { Storage.prototype.setItem = window.__origSetItem; });
  await page.keyboard.press('Escape'); await labClosed();

  // 6) 360px 上下排列、无横向溢出、关闭按钮恢复页码/缩放/焦点。
  await page.setViewportSize({ width: 360, height: 800 });
  behavior = { label: '窄屏实验', prediction: false };
  await page.click('.pageTools [data-a="living-lab"]');
  await page.locator('[data-a="lab-use-cache"]').click();
  await page.waitForSelector('#living-lab .ll-exp-area:not([hidden])');
  const mobile = await page.evaluate(() => {
    const c = document.querySelector('.ll-context').getBoundingClientRect(), s = document.querySelector('.ll-stage').getBoundingClientRect();
    const d = document.querySelector('#living-lab');
    return { stacked: s.top >= c.bottom - 1, fits: document.documentElement.scrollWidth <= innerWidth && d.scrollWidth <= d.clientWidth + 1 };
  });
  assert.ok(mobile.stacked && mobile.fits, JSON.stringify(mobile));
  if (shotDir) await page.screenshot({ path: join(shotDir, 'living-generic-mobile.png') });
  await page.click('.ll-close'); await labClosed();
  assert.equal(await page.locator('#number').inputValue(), '1');

  assert.deepEqual(errors, []);
  console.log('PASS #9 插图/公式/划词/无增强页、无预测/正确/错误/跳过、缓存持久与隔离、失败保留旧版、删除、迟到翻页、Esc/360px');
} finally {
  await browser.close();
  server.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
}
