import assert from 'node:assert/strict';
import { withReader } from './browser-fixture.mjs';

await withReader(async ({ base, page }) => {
  await page.goto(base + '/classic');
  await page.setViewportSize({ width: 390, height: 844 });
  const viewer = page.locator('#viewer');
  const loaded = n => page.waitForFunction(n => {
    const image = document.querySelector('#viewer img');
    return image?.complete && image.naturalWidth > 0 && image.src.endsWith('?n=' + n) &&
      image.closest('#viewer').getAttribute('aria-busy') === 'false';
  }, n);
  const hold = Promise.withResolvers(), ready = Promise.withResolvers(), finished = Promise.withResolvers();
  await page.route('**/page?n=1', async route => {
    const response = await route.fetch();
    ready.resolve();
    await hold.promise;
    await route.fulfill({ response });
    finished.resolve();
  }, { times: 1 });
  await page.locator('#library').getByText('预览').click();
  await ready.promise;
  const busy = await viewer.getAttribute('aria-busy');
  await page.click('#next');
  await loaded(2);
  hold.resolve();
  await finished.promise;
  assert.equal(busy, 'true');
  assert.equal(await viewer.getAttribute('aria-busy'), 'false');
  assert.match(await viewer.locator('img').getAttribute('src'), /n=2$/);
  assert.match(await page.locator('#pdf-original').getAttribute('href'), /#page=2$/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.route('**/page?n=3', route => route.abort(), { times: 1 });
  await page.click('#next');
  await viewer.getByRole('button', { name: '重试本页' }).click();
  await loaded(3);
  assert.equal(await viewer.getByRole('button').count(), 0);
  assert.equal(await viewer.getAttribute('aria-busy'), 'false');
  assert.equal(await page.locator('#next').isDisabled(), true);
  assert.equal(await page.locator('#status.error').count(), 0);
  console.log('PASS 390px 阅读器、快速翻页、图片乱序、末页失败重试');
});
