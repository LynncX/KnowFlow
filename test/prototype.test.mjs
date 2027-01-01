import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { makeServer } from '../server.mjs';
import { deepSeek, checkQuiz, checkPlan } from '../legacy/ai.mjs';

function samplePdf() {
  const stream = text => `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    ...[6, 7].map(i => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << /Font << /F1 5 0 R >> >> /Contents ${i} 0 R >>`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('BT /F1 24 Tf 30 330 Td (A stack is last in, first out.) Tj ET'),
    stream('BT /F1 24 Tf 30 330 Td (A queue is first in, first out.) Tj ET')
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const [i, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += 'xref\n0 8\n0000000000 65535 f \n' +
    offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('') +
    `trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test('reject invalid model anchors, duplicate steps and invalid quiz indices', () => {
  const anchors = new Map([['p2', { page: 2 }]]);
  const step = { anchor: 'p2', title: '队列', reason: '理解先进先出' };
  assert.equal(checkPlan({ steps: [step] }, anchors).steps[0].page, 2);
  assert.equal(checkPlan({ steps: [step, step] }, anchors), null);
  assert.equal(checkPlan({ steps: [{ ...step, anchor: 'p99' }] }, anchors), null);
  assert.equal(checkQuiz({ questions: Array(3).fill({ prompt: '题目', options: ['1', '2', '3', '4'], answer: 4, explanation: '解析' }) }), null);
});
test('HTTP: PDF/video upload, page, captions, seek range, AI and restart', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'knowflow-test-'));
  const directory = join(temp, 'library');
  const mock = async (instruction, content, validate) => {
    if (instruction.includes('推荐')) {
      assert.equal(typeof content, 'string');
      const page = content.match(/(a\d+) .*第 2 页.*queue/i)?.[1];
      const video = content.match(/(a\d+) .*30–40.*Queue operations/i)?.[1];
      assert.ok(page && video, content);
      return validate({ steps: [page, video].map(anchor => ({ anchor, title: '队列', reason: '当前目标' })) });
    }
    assert.ok(content.some(x => x.type === 'image_url'));
    if (instruction.includes('单选题')) {
      assert.match(content[1].text, /36.0 秒/);
      return validate({ questions: ['a', 'b', 'c'].map(prompt => ({ prompt, options: ['1', '2', '3', '4'], answer: 1, explanation: '依据' })) });
    }
    assert.match(content[1].text, /第 2 页/);
    return validate({ answer: '队列先进先出。' });
  };
  const live = process.env.KNOWFLOW_LIVE_TEST === '1';
  const options = { directory, aiEnabled: true, complete: live ? deepSeek(process.env.DEEPSEEK_API_KEY) : mock };
  let server;
  try {
    await mkdir(directory);
    await writeFile(join(directory, 'providers.json'), JSON.stringify({
      local: { protocol: 'openai', baseUrl: 'http://127.0.0.1:8000/v1', apiKey: 'private', model: 'example' }
    }));
    const boot = async () => {
      server = await makeServer(options);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      return `http://127.0.0.1:${server.address().port}`;
    };
    let base = await boot();
    const request = (url, opts) => fetch(base + url, opts);
    assert.match(await (await request('/')).text(), /learn\.js/);
    assert.match(await (await request('/demo')).text(), /src="demo\.js"/);
    assert.match(await (await request('/classic')).text(), /src="\/app\.js"/);
    for (const asset of ['/learn.js', '/learn.css', '/demo.js', '/demo.css', '/app.js', '/style.css', '/mark.svg']) {
      assert.equal((await request(asset, { method: 'HEAD' })).status, 200);
    }
    const asJson = async (res, status = 200) => {
      const payload = await res.json();
      assert.equal(res.status, status, JSON.stringify(payload));
      return payload;
    };
    const upload = (name, body) => request('/api/media?name=' + encodeURIComponent(name), { method: 'POST', body });
    const post = (url, value) => request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
    assert.equal((await request('/')).status, 200);
    const library = await asJson(await request('/api/library'));
    assert.deepEqual(library.presets, [{ name: 'local', model: 'example' }]);
    const missing = await asJson(await post('/api/plan', { provider: { preset: 'missing' } }), 400);
    assert.match(missing.error, /预设不存在/);
    const denied = await request('/api/library', { headers: { Origin: 'https://example.org' } });
    assert.equal(denied.status, 403);
    const pdf = await asJson(await upload('讲义.pdf', samplePdf()), 201);
    assert.equal(pdf.pages, 2);
    await asJson(await upload('坏文档.pdf', 'not a PDF'), 422);
    assert.equal((await request(`/api/media/${pdf.id}/page?n=3`)).status, 404);
    const page = await request(`/api/media/${pdf.id}/page?n=2`);
    assert.equal(page.status, 200);
    assert.equal(Buffer.from(await page.arrayBuffer()).readUInt16BE(0), 0xffd8);
    const fixture = join(temp, 'sample.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x96:r=5:d=40', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', fixture]);
    const video = await asJson(await upload('课程.mp4', await readFile(fixture)), 201);
    const range = await request(`/api/media/${video.id}/file`, { headers: { Range: 'bytes=0-19' } });
    assert.equal(range.status, 206);
    assert.equal((await range.arrayBuffer()).byteLength, 20);
    assert.equal((await request(`/api/media/${video.id}/file`, { headers: { Range: 'bytes=999999999-' } })).status, 416);
    const captions = await asJson(await post(`/api/media/${video.id}/captions`, {
      text: '1\n00:00:00,000 --> 00:00:29,000\nA stack is last in, first out.\n\n2\n00:00:30,000 --> 00:00:39,800\nQueue operations: enqueue adds at the tail, dequeue removes at the head. FIFO preserves insertion order.\n'
    }));
    assert.equal(captions.captions, 2);
    const plan = await asJson(await post('/api/plan', { ids: [pdf.id, video.id], goal: '理解队列和先进先出原理。', profile: '刚开始学数据结构' }));
    assert.ok(plan.steps.length > 0);
    if (!live) {
      assert.equal(plan.steps[0].page, 2);
      assert.equal(plan.steps[1].start, 30);
    }
    assert.ok((await asJson(await post('/api/ask', { id: pdf.id, page: 2, question: '队列是什么？' }))).answer);

    const classicQuiz = await asJson(await post('/api/quiz', { id: video.id, time: 36, learner: 'peer' }));
    assert.equal(classicQuiz.questions.length, 3);
    for (const question of classicQuiz.questions) {
      assert.equal(question.answer, undefined);
      assert.equal(question.explanation, undefined);
    }
    assert.equal(classicQuiz.source.time, 36);
    assert.deepEqual((await asJson(await request('/api/history'))).quizzes, []);
    const submission = { learner: 'peer', sessionId: classicQuiz.sessionId, stage: 'first', answers: [1, 1, 2] };
    const graded = await asJson(await post('/api/attempts', submission));
    assert.equal(graded.stage, 'done');
    assert.equal(graded.recommendation, null);
    if (!live) assert.deepEqual(graded.attempts[0].correct, [true, true, false]);
    assert.deepEqual((await asJson(await post('/api/attempts', submission))).attempts, graded.attempts);

    const quiz = await asJson(await post('/api/quiz', { id: video.id, time: 36 }));
    assert.equal(quiz.questions.length, 3);
    assert.ok(quiz.uuid);
    await asJson(await post('/api/attempt', { quizId: quiz.uuid, answers: [0, 1, 4] }), 400);
    const attempt = await asJson(await post('/api/attempt', { quizId: quiz.uuid, answers: [0, 1, 1] }));
    if (!live) assert.equal(attempt.score, 2);

    await new Promise(resolve => server.close(resolve));
    base = await boot();
    assert.equal((await asJson(await request('/api/library'))).items.length, 2);
    const { sessions } = await asJson(await request('/api/practice?learner=peer'));
    assert.deepEqual(sessions, [graded]);
    assert.deepEqual((await asJson(await request('/api/practice?learner=me'))).sessions, []);
    const history = await asJson(await request('/api/history'));
    assert.equal(history.questions[0].page, 2);
    assert.equal(history.plans[0].uuid, plan.uuid);
    assert.equal(history.quizzes.length, 1);
    assert.equal(history.quizzes[0].uuid, quiz.uuid);
    assert.deepEqual(history.attempts, [attempt]);
    await asJson(await request(`/api/media/${video.id}`, { method: 'DELETE' }));
    assert.equal((await request(`/api/media/${video.id}/file`)).status, 404);
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});
