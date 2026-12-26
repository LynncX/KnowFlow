import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { makeServer } from '../server.mjs';

// 最小合法 JPEG，确保浏览器 <img> 能真实解码加载。
const JPEG = '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjI4LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAABwEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAQABAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AL+AD//Z';

const { chromium } = createRequire(import.meta.url)('playwright');

// 验收 issue #4：扫描页叠加 OCR 文字层后可划选复制，选区携带页码。
const TSV = [
  'level\tpage\tblock\tpar\tline\tword\tx\ty\tw\th\tconf\ttext',
  '1\t1\t0\t0\t0\t0\t0\t0\t1000\t1400\t-1',
  '5\t1\t1\t1\t1\t1\t100\t100\t800\t50\t95\t离散系统的单位脉冲序列',
  '5\t1\t1\t1\t2\t1\t100\t200\t800\t50\t20\t低置信度模糊行',
].join('\n');

const directory = await mkdtemp(join(tmpdir(), 'kf-pagetext-browser-'));
const id = randomUUID();
const sha = 'c'.repeat(64);
await mkdir(join(directory, 'ocr', sha), { recursive: true });
await writeFile(join(directory, 'ocr', sha, '1.tsv'), TSV);
await mkdir(join(directory, id));
await copyFile(new URL('../public/selection-sort.pdf', import.meta.url), join(directory, id, 'source.pdf'));
await writeFile(join(directory, id, 'meta.json'), JSON.stringify({
  id, name: '扫描教材.pdf', ext: '.pdf', kind: 'pdf', sha256: sha, pages: ['', '第二页原生文字内容足够多以避免 OCR']
}));
const server = await makeServer({ directory, aiEnabled: false,
  async renderPage() { return Buffer.from(JPEG, 'base64'); } });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ channel: process.env.KF_BROWSER || 'chrome' });
const page = await browser.newPage({ viewport: { width: 1400, height: 912 } });
page.setDefaultTimeout(8000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await page.goto(base + '/classic');
  await page.locator('#library').getByText('预览').click();
  await page.waitForSelector('#viewer .page-text span');
  const spans = await page.$$eval('#viewer .page-text span', nodes => nodes.map(node => ({
    text: node.textContent, low: node.classList.contains('low'),
    left: parseFloat(node.style.left), top: parseFloat(node.style.top)
  })));
  const expect = [
    { text: '离散系统的单位脉冲序列', low: false, left: 10, top: 100 / 1400 * 100 },
    { text: '低置信度模糊行', low: true, left: 10, top: 200 / 1400 * 100 }
  ];
  assert.equal(spans.length, expect.length);
  for (let i = 0; i < expect.length; i++) {
    assert.equal(spans[i].text, expect[i].text);
    assert.equal(spans[i].low, expect[i].low);
    assert.ok(Math.abs(spans[i].left - expect[i].left) < 0.01, 'left ' + spans[i].left);
    assert.ok(Math.abs(spans[i].top - expect[i].top) < 0.01, 'top ' + spans[i].top);
  }
  const selection = await page.evaluate(async () => {
    const viewer = document.querySelector('#viewer');
    const picked = new Promise(resolve => viewer.addEventListener('pageselection', event => resolve(event.detail), { once: true }));
    const range = document.createRange();
    const span = viewer.querySelector('.page-text span:not(.low)');
    range.selectNodeContents(span);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    viewer.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    const detail = await picked;
    return { detail, copied: sel.toString() };
  });
  assert.equal(selection.copied, '离散系统的单位脉冲序列');
  assert.deepEqual(selection.detail, { page: 1, text: '离散系统的单位脉冲序列' });
  // 原生文字页不叠加文字层
  await page.click('#next');
  await page.waitForFunction(() => document.querySelector('#viewer img')?.src.endsWith('n=2'));
  await page.waitForFunction(() => !document.querySelector('#viewer .page-text'));
  assert.deepEqual(errors, []);
  console.log('PASS 扫描页文字层叠加、划选携带页码、低置信度降级、原生页跳过');
} finally {
  await browser.close();
  server.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
}
