import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withReader } from './browser-fixture.mjs';

let calls = 0, now = new Date(2027, 0, 1, 17).getTime();
const title = '从原页提取证据';
const inputs = [];
const complete = async (_, content, validate) => {
  inputs.push(content);
  const version = ++calls;
  return validate({ questions: [1, 2, 3].map(i => ({
    prompt: '模拟证据题 ' + version + ' 第 ' + i + ' 题', options: ['甲', '乙', '丙', '丁'],
    answer: 2, explanation: '请核对当前页的示例。'
  })) });
};

await withReader(async ({ base, page, pdf, directory }) => {
  async function open(id) {
    await page.goto(base + '/');
    await page.locator('[data-a="go:library"]').first().click();
    await page.locator('[data-a="open:' + id + '"]').first().click();
  }
  async function diagnose() {
    await page.click('[data-a=awaken]').catch(() => {}); // 默认沉浸态时先唤起伴学栏
    await page.click('[data-a="tab:quiz"]');
    await page.getByRole('button', { name: '从当前位置创建知识点' }).click();
    await page.locator('#topic-title:focus').waitFor();
    assert.equal(page.url(), base + '/classic');
    assert.equal(calls, 0);
  }
  const file = join(directory, 'lesson.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x96:r=5:d=10', '-c:v', 'libx264', file]);
  const upload = await fetch(base + '/api/media?name=lesson.mp4', { method: 'POST', body: await readFile(file) });
  assert.equal(upload.status, 201);
  const video = await upload.json();
  await page.goto(base + '/classic?source=' + video.id + '&time=#custom-topic');
  await page.locator('#status.error').waitFor();
  assert.equal(await page.locator('#study').isVisible(), false);
  await page.route('**/api/library', async route => {
    const response = await route.fetch(), json = await response.json();
    json.presets = [{ name: '本机测试', model: 'stub' }];
    await route.fulfill({ response, json });
  });
  await open(video.id);
  await page.click('#viewer [data-a=settings]');
  await page.selectOption('#connection', 'preset:本机测试');
  await page.check('#textOnly');
  await page.click('#settings .primary');
  await page.waitForFunction(() => document.querySelector('#media')?.readyState >= 1);
  await page.locator('#media').evaluate(player => { player.currentTime = 3.5; });
  await page.waitForFunction(() => !document.querySelector('#media').seeking);
  await diagnose();
  await page.waitForFunction(() => document.querySelector('#viewer video')?.currentTime === 3.5);
  assert.equal(await page.locator('#protocol').inputValue(), 'preset:本机测试');
  assert.ok(await page.locator('#textOnly').isChecked());
  await page.unroute('**/api/library');
  await page.goto(base + '/');
  await page.locator('[data-a=settings]').first().click();
  await page.selectOption('#connection', '');
  await page.click('#settings .primary');
  await open(pdf.id);
  await page.click('[data-a=next]');
  await diagnose();
  await page.locator('#viewer[aria-busy="false"] img').waitFor();
  assert.equal(await page.locator('#viewer img').getAttribute('src'), '/api/media/' + pdf.id + '/page?n=2');
  await page.fill('#topic-title', title);
  await page.click('#create-topic');
  const form = page.locator('#exercise form');
  const card = page.locator('#review-state article').filter({ hasText: title });
  const answer = async values => {
    for (const [i,value] of values.entries()) await form.locator('input[name=q' + i + '][value="' + value + '"]').check();
    await form.locator('button.primary').click();
  };
  await answer([0]);
  await page.locator('#phase').getByText('待追问').waitFor();
  await answer([2, 1]);
  await page.waitForFunction(() => document.querySelector('#viewer img')?.src.endsWith('n=2'));
  assert.match(await page.locator('#exercise .transcript').textContent(), /正确/);
  await page.locator('#next-step .primary').click();
  await card.getByText('继续未完成的题组').waitFor();
  await page.reload();
  await answer([2, 2, 1]);
  await card.locator('.needs_work').waitFor();
  await page.click('#correct');
  await answer([2, 2, 2]);
  await page.locator('#exercise h3').filter({ hasText: '订正 3/3' }).waitFor();
  await card.getByText('换一组重练').click();
  await answer([2, 2, 2]);
  await card.locator('.passed').waitFor();
  now += 86400000;
  await page.click('#refresh-reviews');
  await card.getByText('开始次日复习').click();
  await answer([2, 2, 2]);
  await card.locator('.verified').waitFor();
  assert.equal(calls, 4);
  assert.ok(inputs.every(content => typeof content === 'string' && content.includes('PDF 第 2 页')));
  const skill = await card.getAttribute('data-skill');
  await page.goto(base + '/');
  await page.locator('a[href*="' + skill + '"]').filter({ hasText: title }).click();
  await card.locator('.verified').waitFor();
  await page.selectOption('#learner', 'peer');
  await page.locator('#sessions .hint').waitFor();
  assert.equal(await card.count(), 0);
  assert.equal(await page.locator('#topic-existing option').count(), 1);
  assert.equal(await page.locator('#topic-title').inputValue(), '');
  console.log('PASS 首页 PDF 和视频定位、无效位置、自定义知识点、追问回看、刷新续做、订正、重练、次日复习、首页直达和档案切换');
}, { now: () => now, aiEnabled: true, complete });
