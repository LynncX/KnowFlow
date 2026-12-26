import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { makeServer } from '../server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

// 验收 issue #5 MVP：近全屏工作区 + AI 伴学三态 + 划选气泡 + 快捷键。
const TSV = [
  'level\tpage\tblock\tpar\tline\tword\tx\ty\tw\th\tconf\ttext',
  '1\t1\t0\t0\t0\t0\t0\t0\t1000\t1400\t-1',
  '5\t1\t1\t1\t1\t1\t100\t100\t800\t50\t95\t离散系统的单位脉冲序列',
  '5\t1\t1\t1\t2\t1\t100\t300\t800\t50\t95\t采样开关把连续信号变成脉冲序列'
].join('\n');

const JPEG = '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjI4LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAABwEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAQABAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AL+AD//Z';

const directory = await mkdtemp(join(tmpdir(), 'kf-reader-layout-'));
const id = randomUUID();
const sha = 'd'.repeat(64);
await mkdir(join(directory, 'ocr', sha), { recursive: true });
await writeFile(join(directory, 'ocr', sha, '1.tsv'), TSV);
await mkdir(join(directory, id));
await copyFile(new URL('../public/selection-sort.pdf', import.meta.url), join(directory, id, 'source.pdf'));
await writeFile(join(directory, id, 'meta.json'), JSON.stringify({
  id, name: '扫描教材.pdf', ext: '.pdf', kind: 'pdf', sha256: sha, pages: ['第一页']
}));
const asks = [];
const server = await makeServer({ directory, aiEnabled: true,
  async renderPage() { return Buffer.from(JPEG, 'base64'); } });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ channel: process.env.KF_BROWSER || 'chrome' });
const page = await browser.newPage({ viewport: { width: 1400, height: 912 } });
page.setDefaultTimeout(8000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const record = { uuid: 'r1', id, page: 1, question: 'q', answer: '解释内容', sources: [] };
await page.route('**/api/ask', async route => {
  const body = route.request().postDataJSON();
  asks.push(body);
  return route.fulfill({ contentType: 'application/json', body: JSON.stringify(record) });
});
await page.route('**/api/quiz', async route => {
  const body = route.request().postDataJSON();
  asks.push(body);
  return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...record, uuid: 'z1', insufficient: '选区太短' }) });
});
try {
  await page.goto(base + '/');
  await page.getByRole('button', { name: '资料库' }).first().click();
  await page.locator(`[data-a="open:${id}"]`).first().click();
  await page.waitForSelector('#viewer .page-text span');

  // —— 三态布局断言 ——
  const state = () => page.$eval('#viewer', v => v.dataset.companion);
  const sectionBox = () => page.$eval('.reader > section', n => n.getBoundingClientRect().width);
  const companionVisible = () => page.$eval('.companion', n => getComputedStyle(n).display !== 'none');
  assert.equal(await state(), 'hide', '默认沉浸态');
  const hideWidth = await sectionBox();
  assert.ok(hideWidth > 1000, '沉浸态 PDF 占满：' + hideWidth);
  assert.ok(!await companionVisible());
  await page.screenshot({ path: '.context/reader-state-hide.png' });

  await page.locator('[data-a=companion]').click(); // hide → float
  assert.equal(await state(), 'float');
  assert.ok(await companionVisible());
  const floatWidth = await sectionBox();
  assert.ok(Math.abs(floatWidth - hideWidth) < 2, '浮层不挤压 PDF：' + floatWidth);
  const cBox = await page.$eval('.companion', n => n.getBoundingClientRect());
  const sBox = await page.$eval('.reader > section', n => n.getBoundingClientRect());
  assert.ok(cBox.left < sBox.right, '浮层覆盖在 PDF 上');
  await page.screenshot({ path: '.context/reader-state-float.png' });

  await page.locator('[data-a=companion]').click(); // float → dock
  assert.equal(await state(), 'dock');
  const dockWidth = await sectionBox();
  assert.ok(dockWidth < hideWidth * 0.72, '分栏态 PDF 收窄：' + dockWidth);
  assert.ok(await companionVisible());
  await page.screenshot({ path: '.context/reader-state-dock.png' });

  await page.locator('[data-a=companion]').click(); // dock → hide（回到沉浸）
  assert.equal(await state(), 'hide');
  await page.locator('[data-a=awaken]').click();
  assert.equal(await state(), 'float', '隐藏态可经悬浮按钮唤起');
  await page.locator('[data-a=companion]').click(); // float → dock
  await page.locator('[data-a=companion]').click(); // dock → hide
  assert.equal(await state(), 'hide');

  // —— 划选 → 气泡 ——
  const span = page.locator('.page-text span').first();
  const box = await span.boundingBox();
  await page.mouse.move(box.x + 2, box.y + 6);
  await page.mouse.down();
  await page.mouse.move(box.x + 70, box.y + 6, { steps: 6 }); // 字形 10px/字位于 span 顶部行内
  await page.mouse.up();
  await page.waitForTimeout(120);
  await page.waitForSelector('#selbubble:not([hidden])');
  await page.locator('[data-a=sel-explain]').click();
  assert.equal(await state(), 'float', '解释自动唤起伴学浮层');
  await page.waitForFunction(() => document.querySelector('#conversation')?.textContent.includes('解释内容'));
  assert.equal(asks.length, 1);
  assert.equal(asks[0].page, 1, '请求携带页码');
  assert.ok(asks[0].question.includes('第1页选区') && asks[0].question.includes('离散系统'), '请求携带选区原文：' + asks[0].question);

  // 快捷键 E（需先划选）
  await page.mouse.move(box.x + 2, box.y + 6);
  await page.mouse.down();
  await page.mouse.move(box.x + 70, box.y + 6, { steps: 6 }); // 字形 10px/字位于 span 顶部行内
  await page.mouse.up();
  const qCount = await page.$$eval('#conversation .question', n => n.length);
  await page.keyboard.press('e');
  await page.waitForFunction(n => document.querySelectorAll('#conversation .question').length > n, qCount);
  assert.ok(asks.at(-1).question.includes('请解释'), 'E 键触发解释');
  assert.ok(await page.$eval('#selbubble', n => n.hidden), '触发后气泡关闭');
  await page.mouse.click(box.x + 10, box.y + 300); // 折叠旧选区（按下选区会触发文本拖放）
  await page.mouse.move(box.x + 2, box.y + 6);
  await page.mouse.down();
  await page.mouse.move(box.x + 70, box.y + 6, { steps: 6 }); // 字形 10px/字位于 span 顶部行内
  await page.mouse.up();
  await page.waitForSelector('#selbubble:not([hidden])');
  await page.waitForFunction(() => !document.body.classList.contains('busy'));
  await page.keyboard.press('Escape');
  assert.ok(await page.$eval('#selbubble', n => n.hidden), 'Esc 关气泡');
  assert.ok(await page.$eval('#viewer', n => n.open), '阅读器未被 Esc 连带关闭');

  // 快捷键 Q → quiz 管道
  await page.mouse.click(box.x + 10, box.y + 300);
  await page.mouse.move(box.x + 2, box.y + 6);
  await page.mouse.down();
  await page.mouse.move(box.x + 70, box.y + 6, { steps: 6 }); // 字形 10px/字位于 span 顶部行内
  await page.mouse.up();
  await page.keyboard.press('q');
  await page.waitForSelector('#content .summary');
  assert.ok(asks.at(-1).question.includes('考考我'), 'Q 键走 quiz 管道并携带选区');
  assert.ok(await page.$eval('#viewer', n => n.textContent.includes('选区太短')), 'quiz 响应已渲染');

  // —— 移动视口不破版 ——
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2);
  assert.ok(!mobileOverflow, '390px 无横向溢出');
  await page.screenshot({ path: '.context/reader-state-mobile.png' });

  assert.deepEqual(errors, [], '无页面错误');
  console.log('PASS reader-layout：三态布局 / 划选气泡 / 页码选区上下文 / E-Q-Esc 快捷键 / 唤起按钮 / 390px 不破版 /', asks.length, '次管道请求');
} catch (error) {
  await page.screenshot({ path: '/tmp/reader-layout-fail.png' }).catch(() => {});
  console.log('FAIL:', error.message, '@', (error.stack?.split('\n')[1] ?? '').trim().slice(0, 120));
  console.log('asks:', JSON.stringify(asks).slice(0, 400));
  console.log('errors:', errors.join(' | ').slice(0, 300));
  process.exitCode = 1;
} finally {
  await browser.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true, maxRetries: 4 });
}
