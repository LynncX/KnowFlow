import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAI, imageBlock } from '../legacy/ai.mjs';
import { frameImage } from '../legacy/media.mjs';
import { generateQuestions } from '../legacy/custom-questions.mjs';

const questions = ['先放入 A 再放 B，谁先出队？', 'B 后再插入 C，谁在队尾？', '从 D、C、B、A 依次出队，谁最后离开？']
  .map((prompt, index) => ({ prompt, options: ['A', 'B', 'C', 'D'], answer: [0, 2, 0][index], explanation: '队列遵守先进先出。' }));
const item = { kind: 'pdf', id: 'doc', name: '课程.pdf', pages: ['相邻页内容', '队列出队遵守先进先出原则。'], profile: '其他档案' };
const source = { id: item.id, kind: item.kind, name: item.name, page: 2 };
const input = {
  item, source, title: '队列操作', mode: 'diagnosis', previous: [],
  pathOf: () => 'private-path', image: async () => Buffer.from('page'),
  complete: async (system, content, validate) => validate({ questions })
};

test('diagnosis uses only the selected PDF page and topic and returns sanitized questions', async () => {
  const result = await generateQuestions({
    ...input, draft: '用户草稿', source: { ...source, apiKey: 'provider-secret' },
    image: async (doc, page, size) => {
      assert.equal(doc, item);
      assert.deepEqual([page, size], [2, 1400]);
      return Buffer.from('page');
    },
    complete: async (system, content, validate) => {
      assert.match(system, /首题/);
      assert.match(system, /追问/);
      assert.match(system, /证据不足/);
      assert.match(system, /单选题/);
      const sent = JSON.stringify(content);
      assert.match(sent, /队列操作/);
      assert.match(sent, /第 2 页/);
      assert.match(sent, /队列出队遵守先进先出原则/);
      assert.doesNotMatch(system + sent, /相邻页内容|其他档案|用户草稿|provider-secret|private-path/);
      assert.deepEqual(content.filter(block => block.type === 'image_url'), [imageBlock(Buffer.from('page'))]);
      return validate({ questions: questions.map(q => ({ ...q, prompt: ' ' + q.prompt, arbitrary: 'discard' })) });
    }
  });
  assert.deepEqual(result, questions);
});

test('仅文字出题不读取页图或发送视频帧，附近没有字幕时拒绝调用模型', async () => {
  const complete = async (_, content, validate) => {
    assert.equal(typeof content, 'string');
    assert.match(content, /队列/);
    assert.doesNotMatch(content, /image_url/);
    return validate({ questions });
  };
  const text = { ...input, textOnly: true, image: assert.fail, complete };
  await generateQuestions(text);
  const video = { ...text, item: { kind: 'video', id: 'film', duration: 60 },
    source: { kind: 'video', id: 'film', time: 30 }, pathOf: assert.fail };
  await assert.rejects(generateQuestions({ ...video, complete: assert.fail }), { status: 422 });
  video.item.cues = [{ start: 25, end: 31, text: '队列示例' }];
  await generateQuestions(video);
});

test('video uses the selected frame and nearby subtitles only', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'knowflow-questions-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'lesson.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=32x32:r=2:d=90', '-c:v', 'libx264', file]);
  const doc = { id: 'film', name: '课程.mp4', kind: 'video' };
  const cues = [{ start: 2, end: 4, text: '其他片段' }, { start: 46, end: 48, text: '队列先进先出' }];
  const frame = await frameImage(file, 0, 46.5);
  assert.ok(frame.length);
  await generateQuestions({
    ...input, item: { ...doc, duration: 90, stream: 0, cues }, source: { ...doc, time: 46.5 },
    pathOf: () => file, image: assert.fail,
    complete: async (system, content, validate) => {
      const sent = JSON.stringify(content);
      assert.match(sent, /46\.5 秒/);
      assert.match(sent, /队列先进先出/);
      assert.doesNotMatch(sent, /其他片段/);
      assert.deepEqual(content.filter(block => block.type === 'image_url'), [imageBlock(frame)]);
      return validate({ questions });
    }
  });
});

test('retest, retry and tomorrow request three independent new examples and exclude prior prompts', async () => {
  const previous = ['旧题甲', '旧题乙'];
  for (const [mode, label] of [['retest', '复测'], ['retry', '重练'], ['tomorrow', '次日']]) {
    await generateQuestions({
      ...input, mode, previous,
      complete: async (system, content, validate) => {
        assert.ok(system.includes(label));
        assert.match(system, /3 道.*独立.*新/);
        assert.doesNotMatch(system, /追问/);
        for (const prompt of previous) assert.ok(JSON.stringify(content).includes(prompt));
        return validate({ questions });
      }
    });
  }
});

test('reject missing or mismatched evidence before calling the model', async () => {
  for (const bad of [{ ...source, page: 3 }, { ...source, id: 'different' }, { ...source, kind: 'video', time: 2 }]) {
    await assert.rejects(generateQuestions({ ...input, source: bad, complete: assert.fail }), { status: 422 });
  }
  const missing = async () => { throw new Error('private-path'); };
  await assert.rejects(generateQuestions({ ...input, image: missing, complete: assert.fail }),
    error => error.status === 422 && !error.message.includes('private-path'));
  const gone = Object.assign(new Error('原课件已删除。'), { status: 410 });
  await assert.rejects(generateQuestions({ ...input, image: async () => { throw gone; }, complete: assert.fail }),
    error => error === gone);
});

test('invalid, insufficient and repeated quiz data return 422 through the actual provider adapter', async t => {
  const complete = createAI({ protocol: 'openai', model: 'stub', baseUrl: 'https://model.invalid' });
  let response;
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(response) } }] }));
  const cases = [
    [{ insufficient: '无依据' }, /证据不足/],
    [{ questions: [] }, /题/],
    [{ questions: [{ ...questions[0], answer: 4 }, ...questions.slice(1)] }, /题/],
    [{ questions: [questions[0], questions[1], { ...questions[2], prompt: questions[0].prompt }] }, /重复/],
    [{ questions }, /重复/, ['其他旧题', ' B 后再插入 C，谁在队尾? ']]
  ];
  for (const [data, message, previous = []] of cases) {
    response = data;
    await assert.rejects(generateQuestions({ ...input, complete, previous }), { status: 422, message });
  }
  assert.equal(fetch.mock.callCount(), cases.length);
});

test('provider errors pass through unchanged', async () => {
  const failure = Object.assign(new Error('模型服务暂不可用。'), { status: 502 });
  await assert.rejects(generateQuestions({ ...input, complete: async () => { throw failure; } }), error => error === failure);
});
