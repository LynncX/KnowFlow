import assert from 'node:assert/strict';
import { withReader } from './browser-fixture.mjs';

await withReader(async ({ page, base, start, post }) => {
  const pending = await start();
  const first = await start();
  await post('attempts', { sessionId: first.sessionId, stage: 'first', answers: [1] });
  const summary = '**/api/practice?*view=summary*';
  const load = Promise.withResolvers();
  await page.route(summary, async route => { await load.promise; await route.continue(); }, { times: 1 });
  const loading = page.waitForRequest(summary);
  await page.goto(base + '/classic');
  await loading;
  const blocked = await page.locator('#library').getByText('排序练习').isDisabled();
  load.resolve();
  await page.locator('#next-step button').waitFor();
  const queue = Promise.withResolvers();
  await page.route('**/api/reviews?*', async route => { await queue.promise; await route.continue(); }, { times: 1 });
  const updating = page.waitForRequest('**/api/reviews?*');
  await page.locator('#next-step button').click();
  await updating;
  await page.locator('#sessions [data-id="' + pending.sessionId + '"]').click();
  const form = page.locator('#exercise form[data-session-id="' + pending.sessionId + '"]');
  await form.locator('input').last().check();
  await form.locator('button.primary').click();
  await page.locator('#exercise h3').waitFor();
  const refreshed = page.waitForResponse('**/api/reviews?*');
  queue.resolve();
  await (await refreshed).finished();
  await page.locator('#review-state').getByText('继续未完成的题组').waitFor();
  assert.ok(blocked, '首屏载入中不能提前进入练习');

  await page.route(summary, route => route.abort(), { times: 1 });
  await page.reload();
  await page.locator('#history-message').getByText('重新读取').click();
  await page.locator('#review-state').getByText('继续未完成的题组').waitFor();
  assert.equal(await page.locator('#sessions button').count(), 3);
  console.log('PASS 首屏延迟与失败重试、队列在途时提交另一轮');
});

await withReader(async ({ page, base, start, post }) => {
  // The other window imports the lesson after this window took its library snapshot.
  await page.route('**/api/library', route => route.fulfill({ json: { items: [], aiEnabled: false } }), { times: 1 });
  await page.goto(base + '/classic');
  await page.locator('#mastery.unassessed').waitFor();
  const { sessionId } = await start();
  await post('attempts', { sessionId, stage: 'first', answers: [1] });
  const test = await post('retests', { sessionId });
  await post('attempts', { sessionId: test.sessionId, stage: 'first', answers: [1, 1, 0] });
  await page.click('#refresh-reviews');
  await page.locator('#review-state').getByText('换一组重练').click();
  await page.locator('#sessions button[aria-current]').waitFor();
  assert.equal(await page.locator('#phase').textContent(), '待作答');
  assert.equal(await page.locator('#exercise fieldset').count(), 3);
  assert.equal(await page.locator('#library li').count(), 1);
  console.log('PASS 另一窗口导入后通过队列直接开始重练');
});
