import assert from 'node:assert/strict';
import { withReader } from './browser-fixture.mjs';
import { makeExchangeVariant } from '../legacy/exchange.mjs';
import { makeVariant } from '../legacy/variants.mjs';

const stability = 'selection-sort-stability', exchange = 'selection-sort-exchange';
let now = new Date(2026, 11, 31, 23).getTime();
await withReader(async ({ page, base }) => {
  const form = page.locator('#exercise form');
  const card = id => page.locator('#review-state [data-skill="' + id + '"]');
  const answer = async answers => {
    for (const [i, value] of answers.entries()) await form.locator('input[name=q' + i + '][value="' + value + '"]').check();
    await form.locator('button.primary').click();
  };
  await page.goto(base + '/classic');
  await page.locator('#library').getByText('排序练习').click();
  await form.locator('input[name=definition]').waitFor();
  assert.equal(await page.locator('#practice-skill').count(), 1);
  for (const id of [stability, exchange]) {
    if (id === exchange) await page.locator('#library').getByText('排序练习').click();
    await page.selectOption('#practice-skill', id);
    await page.waitForFunction(n => document.querySelector('#exercise input[name=definition]')?.value === n, id === stability ? '2' : '1');
    assert.equal(await form.locator('input[name=exchange]').inputValue(), '3');
    await form.locator('button.primary').click();
    await answer([id === stability ? 1 : 0]);
    if (id === exchange) {
      await page.getByText('待追问', { exact: true }).first().waitFor();
      await answer([1, 0]);
      await page.waitForFunction(() => document.querySelector('#viewer img')?.src.endsWith('n=1'));
    }
    await page.locator('#next-step').getByText(/开始换例复测/).click();
    await card(id).getByText('继续未完成的题组').waitFor();
  }
  await card(stability).getByText('继续未完成的题组').click();
  await answer(makeVariant(0).map(q => q.answer));
  await card(stability).locator('.passed').waitFor();
  await card(exchange).getByText('继续未完成的题组').click();
  const selected = form.locator('input').first();
  await selected.check();
  await page.selectOption('#history-skill', stability);
  await page.waitForFunction(() => document.querySelectorAll('#sessions button').length === 2);
  assert.ok(await selected.isChecked());
  await answer(makeExchangeVariant(0).map(q => q.answer));
  await card(exchange).locator('.passed').waitFor();
  assert.equal(await page.locator('#sessions button').count(), 2);
  now = new Date(2027, 0, 1).getTime();
  await page.click('#refresh-reviews');
  await card(exchange).getByText('开始次日复习').waitFor();
  await card(stability).getByText('开始次日复习').waitFor();
  await page.goto(base + '/classic?skill=' + exchange + '#reviews');
  await card(exchange).getByText('开始次日复习').click();
  await answer(makeExchangeVariant(1).map(q => q.answer));
  await card(exchange).locator('.verified').waitFor();
  await card(stability).getByText('开始次日复习').waitFor();
  await page.selectOption('#history-skill', exchange);
  await page.waitForFunction(() => document.querySelectorAll('#sessions button').length === 3);
  await page.selectOption('#learner', 'peer');
  await page.waitForFunction(() => document.querySelectorAll('#review-state .unassessed').length === 2);
  assert.equal(await page.locator('#sessions button').count(), 0);
  assert.equal(await page.inputValue('#history-skill'), '', '切换档案后应恢复全部记录筛选');
  await page.selectOption('#learner', 'me');
  await page.waitForFunction(() => document.querySelectorAll('#sessions button').length === 5);
  assert.equal(await page.inputValue('#history-skill'), '');
  console.log('PASS 双点独立核对、诊断、回看、双复测、筛选、跨年双到期、独立完成及档案切换');
}, { now: () => now });
