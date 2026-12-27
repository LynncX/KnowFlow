import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeServer } from '../server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const shotDir = process.env.KF_SHOT_DIR;
if (shotDir) await mkdir(shotDir, { recursive: true });

// 测试夹具：分别模拟根轨迹插图、选择排序段落、二项分布公式三类模型的返回。
const fixtures = [
  { title: '根轨迹示意实验', task: '拖动 K，观察极点位置与状态变化。', assumptions: '极点位置由简化示例公式给出，非教材原图测量。',
    block: { type: 'html', title: 'K 与极点', height: 360, code:
      '<svg viewBox="0 0 320 200" style="width:100%"><line x1="10" y1="170" x2="310" y2="170" stroke="#999"/><circle id="p1" cx="50" cy="170" r="6" fill="#0f9d8a"/><circle id="p2" cx="100" cy="170" r="6" fill="#0f9d8a"/></svg><label>K <input id="gain" type="range" min="0" max="10" step="0.5" value="1"></label><output id="state">重根</output><button id="reset">重置</button><script>const g=document.getElementById("gain"),s=document.getElementById("state"),a=document.getElementById("p1"),b=document.getElementById("p2");function draw(){const k=+g.value;const im=k>1?Math.sqrt(k-1)*15:0;const re=k<=1?(-1+Math.sqrt(1-k))*10:0;a.setAttribute("cx",k<=1?60+re:160-im);a.setAttribute("cy",k<=1?170:170-im);b.setAttribute("cx",k<=1?150-re:160+im);b.setAttribute("cy",170+(k>1?im:0));s.textContent=k<1?"两个实根":k===1?"重根":"共轭复根 k="+k}g.addEventListener("input",draw);document.getElementById("reset").addEventListener("click",()=>{g.value=1;draw()});draw();<\/script>' } },
  { title: '选择排序单步实验', task: '点击单步执行观察交换，再重置数组。', assumptions: '用 4 个简化数值演示算法步骤。',
    block: { type: 'html', title: '单步交换', height: 360, code:
      '<svg id="bars" viewBox="0 0 320 200" style="width:100%"></svg><output id="arr">4,3,2,1</output><button id="step">单步</button><button id="reset">重置</button><script>const init=[4,3,2,1];let arr=[...init],i=0;function draw(){document.getElementById("arr").textContent=arr.join(",");document.getElementById("bars").innerHTML=arr.map((v,n)=>"<rect x="+(30+n*70)+" y="+(180-v*35)+" width=45 height="+(v*35)+"></rect>").join("")}document.getElementById("step").addEventListener("click",()=>{if(i<3){let m=i;for(let j=i+1;j<4;j++)if(arr[j]<arr[m])m=j;[arr[i],arr[m]]=[arr[m],arr[i]];i++;draw()}});document.getElementById("reset").addEventListener("click",()=>{arr=[...init];i=0;draw()});draw();<\/script>' } },
  { title: '二项分布概率实验', task: '调节成功概率 p，观察概率质量分布。', assumptions: '固定 n=4，p 为独立伯努利试验成功概率。',
    block: { type: 'html', title: 'p 与分布', height: 360, code:
      '<svg viewBox="0 0 320 200" style="width:100%"><rect id="bar0" x="30" y="40" width="35" height="120" fill="#5b4bdb"/><rect id="bar1" x="100" y="80" width="35" height="80" fill="#5b4bdb"/></svg><label>p <input id="p" type="range" min="0" max="1" step="0.1" value="0.5"></label><output id="pv">0.5</output><button id="reset">重置</button><script>const p=document.getElementById("p");function draw(){const v=+p.value;document.getElementById("pv").textContent=v.toFixed(1);document.getElementById("bar0").setAttribute("height",Math.round((1-v)*(1-v)*150));document.getElementById("bar1").setAttribute("height",Math.round(2*v*(1-v)*150))}p.addEventListener("input",draw);document.getElementById("reset").addEventListener("click",()=>{p.value=0.5;draw()});draw();<\/script>' } }
];

const directory = await mkdtemp(join(tmpdir(), 'kf-exp-mount-'));
const server = await makeServer({ directory, aiEnabled: false });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ channel: process.env.KF_BROWSER || 'chrome' });
const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
const getSandboxFrames = () => page.frames().filter(frame => frame.url().startsWith(base + '/sandbox'));
const waitFrames = async (n = 3) => { for (let i = 0; i < 50; i++) { if (getSandboxFrames().length === n) return getSandboxFrames(); await page.waitForTimeout(100); } throw new Error('sandbox frames 未就绪: ' + getSandboxFrames().map(f => f.url())); };
const waitText = async (frame, selector, expected) => { for (let i = 0; i < 50; i++) { try { if ((await frame.locator(selector).textContent()) === expected) return; } catch {} await page.waitForTimeout(100); } throw new Error('重置后文本未恢复: ' + selector + ' -> ' + expected); };
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await page.goto(base + '/');
  await page.evaluate(fixtures => {
    document.body.innerHTML = '<main id="exp-showcase" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;padding:16px"></main>';
    window.__cleanups = [];
    window.__mountAll = mod => fixtures.forEach((exp, i) => {
      const card = document.createElement('section');
      card.className = 'demo-card';
      card.style.minWidth = '0';
      const h = document.createElement('h3'); h.textContent = exp.title;
      const task = document.createElement('p'); task.textContent = exp.task; task.style.fontSize = '12px';
      const host = document.createElement('div'); host.className = 'mount-slot';
      card.append(h, task, host); document.querySelector('#exp-showcase').append(card);
      window.__cleanups.push(mod.mountExperiment(host, exp));
    });
    return import('/experiment.mjs').then(mod => { window.__mod = mod; window.__mountAll(mod); });
  }, fixtures);
  const sandboxFrames = await waitFrames();
  assert.equal(sandboxFrames.length, 3);
  assert.equal(await page.locator('iframe.exp-frame').evaluateAll(els => els.every(el => el.getAttribute('sandbox') === 'allow-scripts' && el.getAttribute('referrerpolicy') === 'no-referrer')), true);

  // 1) 拖 K 看极点状态变化 + 外层重置恢复。
  const f0 = sandboxFrames[0];
  await f0.locator('#gain').fill('4');
  await page.waitForFunction(() => window.__cleanups.length === 3);
  assert.match(await f0.locator('#state').textContent(), /共轭复根/);
  await page.locator('.exp-reset').nth(0).click();
  await page.waitForFunction(() => window.__cleanups.length === 3);
  const f0After = getSandboxFrames()[0];
  await waitText(f0After, '#state', '重根');

  // 2) 单步看交换 + 重置。
  const f1 = (await waitFrames())[1];
  await f1.locator('#step').click();
  assert.notEqual(await f1.locator('#arr').textContent(), '4,3,2,1');
  await page.locator('.exp-reset').nth(1).click();
  await waitFrames();
  const f1After = getSandboxFrames()[1];
  await f1After.locator('#arr').waitFor();
  await waitText(f1After, '#arr', '4,3,2,1');

  // 3) 调 p 看柱变化 + 重置。
  const f2 = (await waitFrames())[2];
  const beforeH = Number(await f2.locator('#bar0').getAttribute('height'));
  await f2.locator('#p').fill('0.8');
  assert.notEqual(Number(await f2.locator('#bar0').getAttribute('height')), beforeH);
  await page.locator('.exp-reset').nth(2).click();
  await waitFrames();
  const f2After = getSandboxFrames()[2];
  await f2After.locator('#pv').waitFor();
  await waitText(f2After, '#pv', '0.5');
  if (shotDir) await page.screenshot({ path: join(shotDir, 'generated-experiments-desktop.png') });

  // 360px 单列不溢出，卸载无 iframe/监听残留。
  await page.setViewportSize({ width: 360, height: 800 });
  await page.evaluate(() => { document.querySelector('#exp-showcase').style.gridTemplateColumns = 'minmax(0,1fr)'; });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (shotDir) await page.screenshot({ path: join(shotDir, 'generated-experiments-mobile.png') });
  await page.evaluate(() => { window.__cleanups.forEach(fn => { fn(); fn(); }); });
  assert.equal(await page.locator('iframe.exp-frame').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS 三学科模拟协议 HTML 沙箱实操作（拖动/单步/调参/重置/卸载）与 360px 布局');
} finally {
  await browser.close();
  server.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
}
