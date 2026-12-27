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
const JPEG = '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjI4LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAABwEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAQABAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AL+AD//Z';
const directory = await mkdtemp(join(tmpdir(), 'kf-living-'));
const enhanced = randomUUID(), plain = randomUUID(), sha = 'b'.repeat(64);
await mkdir(join(directory, 'mineru', sha, 'assets'), { recursive: true });
await writeFile(join(directory, 'mineru', sha, '1.json'), JSON.stringify({ page: 1, blocks: [
  { kind: 'equation', bbox: [0.1, 0.1, 0.5, 0.2], latex: 's^2 + 2s + K = 0' },
  { kind: 'chart', bbox: [0.15, 0.4, 0.85, 0.85], image: 'page_1_chart_1.jpg' }
] }));
await writeFile(join(directory, 'mineru', sha, '2.json'), JSON.stringify({ page: 2, blocks: [] }));
await writeFile(join(directory, 'mineru', sha, 'assets', 'page_1_chart_1.jpg'), Buffer.from(JPEG, 'base64'));
for (const [key, name, pages, hash] of [[enhanced, '增强教材.pdf', ['', 'b'], sha], [plain, '普通教材.pdf', ['a', 'b'], 'a'.repeat(64)]]) {
  await mkdir(join(directory, key));
  await copyFile(new URL('../public/selection-sort.pdf', import.meta.url), join(directory, key, 'source.pdf'));
  await writeFile(join(directory, key, 'meta.json'), JSON.stringify({ id: key, name, ext: '.pdf', kind: 'pdf', sha256: hash, pages }));
}
const server = await makeServer({ directory, aiEnabled: false, async renderPage() { return Buffer.from(JPEG, 'base64'); } });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ channel: process.env.KF_BROWSER || 'chrome' });
const page = await browser.newPage({ viewport: { width: 1400, height: 912 } });
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const openMaterial = async name => {
  if (await page.locator('#viewer').evaluate(node => node.open)) await page.locator('#viewer [data-a=close]').click();
  await page.locator('.material').filter({ hasText: name }).locator('button.lesson').click();
  await page.waitForSelector('#viewer #scan');
};
const labClosed = async () => {
  await page.waitForFunction(() => !document.querySelector('#living-lab')?.open && document.querySelectorAll('#living-lab .rlab').length === 0);
  assert.equal(await page.locator('#living-lab .rlab').count(), 0);
};

try {
  await page.goto(base + '/');
  await page.locator('aside [data-a="go:library"]').click();
  await page.waitForSelector('.material');
  // A1: 360px mount, keyboard control, and repeated mount/cleanup without residue.
  await page.evaluate(async () => {
    const { mountRootLocus } = await import('/root-locus.mjs');
    const host = document.createElement('div');
    host.id = 'a1-check-host';
    Object.assign(host.style, { position: 'fixed', left: '0', top: '0', width: '360px', background: '#fff', zIndex: '999' });
    document.body.append(host);
    for (let i = 0; i < 6; i++) {
      const cleanup = mountRootLocus(host);
      if (host.querySelectorAll('.rlab').length !== 1) throw new Error('重复挂载残留');
      cleanup(); cleanup();
      if (host.children.length !== 0) throw new Error('cleanup 未清空');
    }
    window.__cleanupA1 = mountRootLocus(host);
    host.querySelector('.rlab-slider').focus();
  });
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('#a1-check-host .rlab-slider').inputValue(), '0.51', '方向键调节 K');
  await page.locator('#a1-check-host .rlab-reset').click();
  assert.equal(await page.locator('#a1-check-host .rlab-slider').inputValue(), '0.5', '重置回 K=0.5');
  const narrowFits = await page.evaluate(() => {
    const host = document.querySelector('#a1-check-host');
    const fits = host.querySelector('.rlab-card').scrollWidth <= host.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    window.__cleanupA1(); window.__cleanupA1();
    host.remove();
    return fits;
  });
  assert.ok(narrowFits, 'A1 360px 不溢出');
  assert.equal(await (await fetch(base + '/root-locus.mjs')).status, 200);

  // Plain PDF (no MinerU): toolbar entry + skip + K=2 readout + Esc state/focus restoration.
  await openMaterial('普通教材');
  await page.click('[data-a="zoom"]');
  await page.locator('#sheet').evaluate(el => { el.scrollTop = 90; });
  const savedScroll = await page.locator('#sheet').evaluate(el => el.scrollTop);
  await page.click('.pageTools [data-a="living-lab"]');
  await page.waitForSelector('#living-lab[open]');
  assert.match(await page.locator('.ll-disclaimer').textContent(), /非原图重建/);
  await page.waitForFunction(() => { const img = document.querySelector('.ll-source-img'); return img?.complete && img.naturalWidth > 0; });
  assert.ok(await page.locator('.ll-source-img').isVisible());
  assert.match(await page.locator('.ll-equation').textContent(), /s² \+ 2s \+ K = 0/);
  await page.click('[data-a="lab-skip"]');
  assert.equal(await page.locator('#living-lab').getAttribute('data-outcome'), 'skip');
  await page.click('.ll-mission-actions [data-k="2"]');
  assert.equal((await page.locator('#living-lab .rlab-r1').textContent()).replace(/\s+/g, ''), '−1+i');
  assert.equal((await page.locator('#living-lab .rlab-r2').textContent()).replace(/\s+/g, ''), '−1−i');
  await page.keyboard.press('Escape');
  await labClosed();
  assert.ok(await page.locator('#sheet').evaluate(el => el.classList.contains('zoom')));
  assert.equal(Math.round(await page.locator('#sheet').evaluate(el => el.scrollTop)), Math.round(savedScroll));
  assert.equal(await page.evaluate(() => document.activeElement?.dataset?.a), 'living-lab');

  // Enhanced chart card: explicit choice, wrong prediction, cross K=1, close button restores card/focus.
  await openMaterial('增强教材');
  await page.waitForSelector('#viewer .object-spot.chart');
  await page.locator('#viewer .object-spot.chart').click();
  await page.locator('#viewer .object-card .object-lab-btn').click();
  await page.locator('[data-a="lab-predict:real"]').click();
  assert.equal(await page.locator('#living-lab').getAttribute('data-outcome'), 'real');
  assert.ok(await page.locator('.ll-feedback.wrong').isVisible());
  await page.locator('#living-lab .rlab-slider').evaluate(el => { el.value = '1.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.match(await page.locator('.ll-mission-state').textContent(), /已越过 K=1/);
  await page.locator('.ll-close').click();
  await labClosed();
  assert.equal(await page.locator('#viewer .object-card').evaluate(el => el.hidden), false, '关闭实验后原插图卡仍在');
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('object-lab-btn')), true);

  // Programmatic page flip while lab is open closes and disposes experiment.
  await page.locator('#viewer .object-card .object-lab-btn').click();
  await page.evaluate(() => document.querySelector('#viewer [data-a="next"]').click());
  await labClosed();
  await page.waitForFunction(() => document.querySelector('#viewer #number')?.value === '2');
  await page.waitForFunction(() => !document.querySelector('#viewer .object-spot'));
  await page.evaluate(() => document.querySelector('#viewer [data-a="prev"]').click());
  await page.waitForSelector('#viewer .object-spot.chart');
  await page.locator('#viewer .object-spot.chart').click();

  // Correct prediction path + desktop screenshot.
  await page.locator('#viewer .object-card .object-lab-btn').click();
  await page.locator('[data-a="lab-predict:complex"]').click();
  assert.equal(await page.locator('#living-lab').getAttribute('data-outcome'), 'complex');
  await page.click('.ll-mission-actions [data-k="2"]');
  if (shotDir) await page.screenshot({ path: join(shotDir, 'living-textbook-desktop.png'), fullPage: false });

  // Narrow 360px: stacked original context + experiment, no viewport overflow.
  await page.setViewportSize({ width: 360, height: 800 });
  const mobileLayout = await page.evaluate(() => {
    const context = document.querySelector('.ll-context').getBoundingClientRect();
    const stage = document.querySelector('.ll-stage').getBoundingClientRect();
    return { fits: document.documentElement.scrollWidth <= innerWidth && document.querySelector('.ll-dialog').scrollWidth <= document.querySelector('.ll-dialog').clientWidth + 1,
      stacked: stage.top >= context.bottom - 1 };
  });
  assert.ok(mobileLayout.fits, '移动端弹窗无横向溢出');
  assert.ok(mobileLayout.stacked, '移动端原图在上、实验在下');
  if (shotDir) await page.screenshot({ path: join(shotDir, 'living-textbook-mobile.png'), fullPage: false });
  assert.deepEqual(errors, []);
  console.log('PASS A1 数学/窄屏/清理 + A2 正确/错误/跳过、K=2、Esc/关闭恢复、换页清理、移动端堆叠');
} finally {
  await browser.close();
  server.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
}
