import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { makeServer } from '../server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

// 验收：增强页出现可点击公式/插图热区，点击出轻量卡（LaTeX + 裁剪图）；
// 无增强数据的资料零 /objects 请求；空增强页无热区。
const JPEG = '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjI4LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAABwEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAQABAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AL+AD//Z';

const directory = await mkdtemp(join(tmpdir(), 'kf-mineru-browser-'));
const id = randomUUID(), plain = randomUUID();
const sha = '9'.repeat(64);
await mkdir(join(directory, 'mineru', sha, 'assets'), { recursive: true });
await writeFile(join(directory, 'mineru', sha, '1.json'), JSON.stringify({ page: 1, blocks: [
  { kind: 'equation', bbox: [0.1, 0.1, 0.5, 0.2], latex: 'G (z) = \\frac {0.368z + 0.264}{(z-1)(z-0.368)}' },
  { kind: 'chart', bbox: [0.2, 0.5, 0.8, 0.8], image: 'page_1_chart_1.jpg' }
] }));
await writeFile(join(directory, 'mineru', sha, '2.json'), JSON.stringify({ page: 2, blocks: [] }));
await writeFile(join(directory, 'mineru', sha, 'assets', 'page_1_chart_1.jpg'), Buffer.from(JPEG, 'base64'));
for (const key of [id, plain]) {
  await mkdir(join(directory, key));
  await copyFile(new URL('../public/selection-sort.pdf', import.meta.url), join(directory, key, 'source.pdf'));
}
await writeFile(join(directory, id, 'meta.json'), JSON.stringify({
  id, name: '增强教材.pdf', ext: '.pdf', kind: 'pdf', sha256: sha, pages: ['', 'b', 'c']
}));
await writeFile(join(directory, plain, 'meta.json'), JSON.stringify({
  id: plain, name: '普通教材.pdf', ext: '.pdf', kind: 'pdf', sha256: 'a'.repeat(64), pages: ['x']
}));
const server = await makeServer({ directory, aiEnabled: false,
  async renderPage() { return Buffer.from(JPEG, 'base64'); } });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const objectRequests = [];
const browser = await chromium.launch({ channel: process.env.KF_BROWSER || 'chrome' });
const page = await browser.newPage({ viewport: { width: 1400, height: 912 } });
page.setDefaultTimeout(8000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => { if (request.url().includes('/objects?')) objectRequests.push(request.url()); });
try {
  // 未增强的资料：零 /objects 请求
  await page.goto(base + '/classic');
  const rowOf = name => page.locator('#library li').filter({ hasText: name });
  await rowOf('普通教材').getByRole('button', { name: '预览' }).click();
  await page.waitForFunction(() => document.querySelector('#viewer img')?.complete);
  assert.deepEqual(objectRequests, [], '未增强资料不应请求 /objects');
  // 增强资料第 1 页：2 个热区，点击公式出卡
  await rowOf('增强教材').getByRole('button', { name: '预览' }).click();
  await page.waitForSelector('#viewer .object-spot');
  assert.equal(await page.locator('#viewer .object-spot').count(), 2);
  await page.locator('#viewer .object-spot.equation').click();
  await page.waitForSelector('#viewer .object-card:not([hidden])');
  assert.match(await page.locator('#viewer .object-card .latex').textContent(), /0\.368z/);
  assert.equal(await page.locator('#viewer .object-card img').count(), 0, '纯公式卡不含裁剪图');
  // Esc 关闭
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#viewer .object-card').evaluate(node => node.hidden), true);
  // 点击插图热区：裁剪图展示且真实加载
  await page.locator('#viewer .object-spot.chart').click();
  const chart = page.locator('#viewer .object-card img');
  await chart.waitFor();
  assert.ok(await chart.evaluate(node => node.complete && node.naturalWidth > 0), '裁剪图应真实加载');
  await page.keyboard.press('Escape');
  // 第 2 页：增强但无对象 → 无热区
  await page.click('#next');
  await page.waitForFunction(() => document.querySelector('#viewer img')?.src.endsWith('n=2'));
  await page.waitForFunction(() => !document.querySelector('#viewer .object-spot'));
  assert.deepEqual(errors, []);
  console.log('PASS 对象热区、公式卡 LaTeX、插图裁剪图加载、Esc 关闭、未增强零请求、空页无热区');
} finally {
  await browser.close();
  server.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
}
