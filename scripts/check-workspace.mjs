import assert from 'node:assert/strict';
import { withReader } from './browser-fixture.mjs';

const stability = 'selection-sort-stability', exchange = 'selection-sort-exchange';
const link = id => '/classic?skill=' + id + '#reviews';
const midnight = new Date(2026, 11, 27).getTime();
const fresh = (id, title) => ({ id, title, mastery: { level: 'unassessed' }, tasks: [], activeId: null, diagnosis: null });

await withReader(async ({ base, page }) => {
  const errors = [], writes = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('request', request => {
    if (request.method() === 'POST') writes.push(request.url());
  });
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const panel = page.locator('.real-review');
  const row = id => panel.locator('a[href="' + link(id) + '"]');
  const home = page.locator('aside [data-a="go:home"]');
  const visibleAgain = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const selectProfile = learner => page.evaluate(value => {
    localStorage.setItem('knowflow-learner', value);
    window.dispatchEvent(new StorageEvent('storage', { key: 'knowflow-learner', newValue: value }));
  }, learner);

  let now, skills, pending;
  await page.route('**/api/reviews?*', async route => {
    const owner = new URL(route.request().url()).searchParams.get('learner');
    const json = { now, skills: owner === 'peer' ? [
      fresh(stability, '排序稳定性'),
      { ...fresh(exchange, '首轮最小项与交换'), diagnosis: { stage: 'followup', available: true, sessionId: 'peer' } }
    ] : structuredClone(skills) };
    if (pending) {
      const delay = pending;
      pending = null;
      await delay.promise;
    }
    await route.fulfill({ json });
  });

  for (const path of ['/', '/demo']) {
    now = midnight - 60_000;
    skills = [
      { ...fresh(stability, '排序稳定性'), mastery: { level: 'passed', score: 3 },
        tasks: [{ kind: 'tomorrow', available: true, ready: false, sessionId: 'day', dueAt: midnight }] },
      { ...fresh(exchange, '首轮最小项与交换'), mastery: { level: 'needs_work', score: 1 },
        tasks: [{ kind: 'retry', available: true, ready: true, sessionId: 'retry', dueAt: now }] }
    ];
    await page.goto(base + path);
    await row(exchange).waitFor();
    assert.match(await panel.innerText(), /档案 A/);
    assert.equal(await panel.locator('a').first().getAttribute('href'), link(exchange));
    assert.match(await row(exchange).innerText(), /待巩固.*1\/3/s);
    assert.match(await row(exchange).innerText(), /立即重练/);
    assert.match(await row(stability).innerText(), /初步通过.*查看安排/s);
    for (const width of [1400, 360]) {
      await page.setViewportSize({ width, height: 850 });
      assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth &&
        node.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth));
    }
    const draft = page.locator('#goal');
    if (path === '/') await draft.fill('保留这段输入');
    now = midnight;
    skills[0].tasks[0].ready = true;
    await page.clock.fastForward(61_000);
    await row(stability).getByText(/开始复习/).waitFor();

    // Hold a response from A until the profile B request has finished.
    const delay = pending = Promise.withResolvers();
    const started = page.waitForRequest('**/api/reviews?learner=me');
    await visibleAgain();
    const stale = await started;
    await selectProfile('peer');
    await row(exchange).getByText(/继续诊断/).waitFor();
    const finished = page.waitForEvent('requestfinished', request => request === stale);
    delay.resolve();
    await finished;
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.match(await panel.innerText(), /档案 B/);
    assert.doesNotMatch(await panel.innerText(), /待巩固|初步通过/);
    if (path === '/') {
      assert.equal(await draft.inputValue(), '保留这段输入');
      assert.ok(await draft.evaluate(input => input === document.activeElement));
    }
    skills[1].activeId = 'open';
    await selectProfile('me');
    await row(exchange).getByText(/继续练习/).waitFor();
    assert.doesNotMatch(await row(exchange).innerText(), /立即重练/);
    skills[1].activeId = null;
    skills[1].tasks[0].available = false;
    skills[1].tasks[0].ready = false;
    if (path === '/') {
      await page.setViewportSize({ width: 1400, height: 900 });
      await page.click('aside [data-a="go:library"]');
      assert.equal(await panel.count(), 0);
      page.once('dialog', dialog => dialog.accept());
      await page.click('[data-a^="delete:"]');
      await page.waitForSelector('.material', { state: 'detached' });
      await home.click();
    } else {
      await visibleAgain();
    }
    await row(exchange).getByText(/失效/).waitFor();
    assert.match(await row(exchange).innerText(), /待巩固.*1\/3/s);
    assert.doesNotMatch(await row(exchange).innerText(), /立即重练/);
    await row(exchange).click();
    await page.waitForFunction(id => document.activeElement.dataset.skill === id, exchange);
    console.log(path, '双知识点入口、跨日刷新、档案隔离、失效记录和移动端布局通过。');
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});
