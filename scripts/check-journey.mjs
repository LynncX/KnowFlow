import assert from 'node:assert/strict';
import { makeVariant } from '../legacy/variants.mjs';
import { withReader } from './browser-fixture.mjs';

let now = new Date(2026, 11, 31, 22, 30).getTime();
await withReader(async ({ page, base, pdf }) => {
  const form = page.locator('#exercise form');
  const submit = async answers => {
    for (const [i, answer] of answers.entries()) {
      await form.locator(`input[name="q${i}"][value="${answer}"]`).check();
    }
    await form.locator('button.primary').click();
  };
  const pass = async index => {
    await submit(makeVariant(index).map(q => q.answer));
    await page.locator('#exercise h3').filter({ hasText: '首次 3/3' }).waitFor();
  };
  const verified = async () => {
    await page.locator('#mastery.verified').waitFor();
    assert.match(await page.locator('#review-state').innerText(), /没有待办/);
    assert.equal(await page.locator('#sessions button').count(), 3);
    assert.match(await page.locator('#exercise h3').innerText(), /隔日通过/);
  };

  await page.goto(base + '/classic');
  await page.locator('#library').getByText('排序练习').click();
  await form.locator('button.primary').click();
  await submit([0]);
  await page.locator('#phase').getByText('待追问').waitFor();
  await submit([0, 1]);
  await page.waitForFunction(({ id, definition }) => {
    const img = document.querySelector('#viewer img');
    return img?.naturalWidth > 0 && img.src.endsWith('/api/media/' + id + '/page?n=' + definition);
  }, { id: pdf.id, definition: pdf.suggestedPages.definition });

  const fullReads = [];
  const observe = request => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === '/api/practice' && url.searchParams.get('view') !== 'summary') {
      fullReads.push(url.pathname + url.search);
    }
  };
  page.on('request', observe);
  await page.locator('#next-step').getByText(/开始换例复测/).click();
  await pass(0);
  await page.locator('#mastery.passed').waitFor();
  assert.match(await page.locator('#review-state').innerText(), /开放次日复习/);
  now = new Date(2027, 0, 1).getTime();
  await page.locator('#refresh-reviews').click();
  await page.locator('#review-state').getByText('开始次日复习').click();
  await pass(1);
  await verified();
  page.off('request', observe);

  await page.reload();
  await verified();
  await page.locator('#learner').selectOption('peer');
  await page.locator('#mastery.unassessed').waitFor();
  assert.equal(await page.locator('#sessions button').count(), 0);
  await page.locator('#learner').selectOption('me');
  await verified();
  assert.deepEqual(fullReads, [], '复测和次日复习的创建、提交都不应全量读取历史');
  console.log('PASS 诊断、追问、定向回看、换例复测、跨年零点复习、刷新与档案隔离，期间全量历史请求 0 次');
}, { now: () => now });
