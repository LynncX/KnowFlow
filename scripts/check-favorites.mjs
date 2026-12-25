import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const directory = await mkdtemp(join(tmpdir(), 'knowflow-favorites-'));
const server = await makeServer({ directory, aiEnabled: false });
let browser;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:' + server.address().port + '/demo');
  await page.waitForSelector('.real-review strong');
  const favorite = (where, id = 0) => page.locator(where + ' [data-a="save:' + id + '"]');
  const active = () => page.evaluate(() => document.activeElement.dataset.a || document.activeElement.tagName);
  async function checkButton(where, pressed, id) {
    const button = favorite(where, id);
    const label = pressed ? '取消收藏' : '收藏';
    assert.equal(await button.getAttribute('aria-pressed'), String(pressed));
    assert.equal(await button.getAttribute('aria-label'), label);
    assert.equal(await button.getAttribute('title'), label);
    assert.equal(await button.locator('svg').getAttribute('fill'), pressed ? 'currentColor' : 'none');
  }

  await favorite('.hero').focus();
  const before = await page.evaluateHandle(() => ({
    button: document.activeElement,
    main: [...document.querySelectorAll('main *')],
    aside: [...document.querySelectorAll('aside *')],
    waves: [...document.querySelectorAll('.waves, .waves *')]
  }));
  await page.keyboard.press('Enter');
  const stats = await before.evaluate(({ button, ...groups }) => ({
    focused: document.activeElement === button,
    ...Object.fromEntries(Object.entries(groups).map(([name, nodes]) =>
      [name, [nodes.filter(node => node.isConnected).length, nodes.length]]))
  }));
  console.log('首页按 Enter 收藏后保留节点 [保留数, 总数]', stats);
  assert.equal(stats.focused, true);
  for (const [kept, total] of [stats.main, stats.aside, stats.waves]) assert.equal(kept, total);
  await checkButton('.hero', true);
  await favorite('.hero').click();
  assert.equal(await active(), 'save:0');
  await checkButton('.hero', false);

  await page.click('aside [data-a="nav:1"]');
  await favorite('main').click();
  await checkButton('main', true);
  await page.click('main [data-a="learn:0"]');
  await favorite('dialog').press('Enter');
  assert.equal(await active(), 'save:0');
  await checkButton('dialog', false);
  await checkButton('main', false);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog').open);
  assert.equal(await active(), 'learn:0');
  await page.click('aside [data-a="nav:4"]');
  const heading = page.locator('main .group h3');
  assert.equal(await heading.textContent(), '收藏片段 · 1');
  await page.click('main header [data-a="search"]');
  await favorite('dialog').click();
  await checkButton('dialog', true);
  await checkButton('main', true);
  assert.equal(await heading.textContent(), '收藏片段 · 2');
  await page.keyboard.press('Escape');
  const otherRow = await favorite('main', 1).elementHandle();
  await favorite('main').press('Enter');
  assert.equal(await otherRow.evaluate(node => node === document.activeElement), true);
  assert.equal(await heading.textContent(), '收藏片段 · 1');
  await favorite('main', 1).click();
  assert.equal(await active(), 'H3');
  assert.equal(await heading.textContent(), '收藏片段 · 0');
  assert.equal(await page.locator('.group .empty').count(), 1);
  await page.click('main header [data-a="search"]');
  await favorite('dialog').press('Enter');
  assert.equal(await page.locator('.group .empty').count(), 0);
  await page.keyboard.press('Escape');
  await page.click('main [data-a="learn:0"]');
  await favorite('dialog').press('Enter');
  assert.equal(await active(), 'save:0');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement.tagName === 'H3');
  await page.reload();
  await page.click('aside [data-a="nav:4"]');
  assert.equal(await page.locator('.group .empty').count(), 1);
  // A quiz can still change a study plan when opened from search.
  await page.click('aside [data-a="nav:2"]');
  await page.click('main header [data-a="search"]');
  await page.click('dialog [data-a="learn:0"]');
  await page.click('dialog [data-a="quiz"]');
  await page.click('dialog [data-a="answer:0"]');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('aside [data-a="nav:3"] em').textContent === '4');
  assert.deepEqual(errors, []);
  console.log('通过首页、资料库、学习室、搜索、收藏移除与刷新持久化检查。');
} finally {
  await browser?.close();
  server.close();
  await once(server, 'close');
  await rm(directory, { recursive: true, force: true });
}
