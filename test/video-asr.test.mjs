import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../server.mjs';
import { asrStatus, formatTimestampZh, normalizeSegments, parseTranscriptPayload } from '../legacy/asr.mjs';

const LECTURE_SEGMENTS = [
  { start: 10, end: 48, text: '欢迎来到自动控制原理课程，本段介绍拉普拉斯变换如何把时域微分方程转化为复频域代数方程。' },
  { start: 72, end: 112, text: '传递函数定义为零初始条件下输出拉氏变换与输入拉氏变换之比，仅取决于系统本身结构参数。' },
  { start: 130, end: 172, text: '劳斯赫尔维茨稳定判据通过特征方程系数构造劳斯表，第一列元素全为正数时闭环系统稳定。' },
  { start: 190, end: 232, text: '根轨迹法研究开环增益变化时闭环极点在复平面上的移动轨迹，分离点满足导数为零条件。' },
  { start: 252, end: 292, text: '伯德图由对数幅频特性曲线与相频特性曲线组成，相位裕度和增益裕度衡量系统相对稳定性。' },
  { start: 312, end: 352, text: '奈奎斯特稳定判据利用开环频率特性包围负一加零j点的圈数判断闭环右半平面极点个数。' },
  { start: 372, end: 412, text: '超前校正网络在截止频率附近提供正相角补偿，提高相位裕度并加快瞬态响应速度。' },
  { start: 432, end: 472, text: '离散采样控制系统引入零阶保持器会产生额外相位滞后，需用脉冲传递函数与朱利判据分析稳定性。' }
];

const BENCHMARK_QUERIES = [
  { q: '拉普拉斯变换 复频域代数方程', expectStart: 0, expectEnd: 60 },
  { q: '传递函数 零初始条件', expectStart: 60, expectEnd: 120 },
  { q: '劳斯表 第一列元素 稳定判据', expectStart: 120, expectEnd: 180 },
  { q: '根轨迹法 闭环极点 分离点', expectStart: 180, expectEnd: 240 },
  { q: '伯德图 相位裕度 增益裕度', expectStart: 240, expectEnd: 300 },
  { q: '奈奎斯特稳定判据 包围圈数', expectStart: 300, expectEnd: 360 },
  { q: '超前校正网络 正相角补偿', expectStart: 360, expectEnd: 420 },
  { q: '零阶保持器 朱利判据 脉冲传递函数', expectStart: 420, expectEnd: 480 }
];

async function startServer(directory, extra = {}) {
  const server = await makeServer({
    directory,
    aiEnabled: Boolean(extra.complete),
    ...extra
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    server,
    base,
    async close() {
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  };
}

async function seedCaptionlessVideo(directory, id, name = '自动控制原理无字幕精讲.mp4', duration = 480) {
  const dir = join(directory, id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'source.mp4'), Buffer.from('synthetic-mp4-placeholder'));
  await writeFile(join(dir, 'meta.json'), JSON.stringify({
    id,
    name,
    ext: '.mp4',
    kind: 'video',
    series: '自动控制原理',
    duration,
    stream: 0,
    cues: []
  }));
}

test('ASR 工具函数：支持 verbose_json、chunks、SRT/VTT 解析与时间格式化', () => {
  assert.equal(formatTimestampZh(0), '第 0 秒');
  assert.equal(formatTimestampZh(85), '第 1 分 25 秒');

  const fromVerbose = parseTranscriptPayload(JSON.stringify({
    text: '完整文本',
    segments: [
      { start: 12.4, end: 18.9, text: '  劳斯判据  第一列  ' },
      { start: -5, end: 2, text: '无效负时间' },
      { start: 30, end: 35, text: '   ' }
    ]
  }), 120);
  assert.equal(fromVerbose.length, 1);
  assert.equal(fromVerbose[0].text, '劳斯判据 第一列');
  assert.equal(fromVerbose[0].source, 'asr');

  const fromHf = parseTranscriptPayload({
    chunks: [{ timestamp: [5, 11], text: '伯德图相位裕度' }]
  }, 120);
  assert.equal(fromHf.length, 1);
  assert.equal(fromHf[0].start, 5);
  assert.equal(fromHf[0].end, 11);

  const fromSrt = parseTranscriptPayload(
    '1\n00:00:05,000 --> 00:00:12,000\n根轨迹分离点计算\n',
    120
  );
  assert.equal(fromSrt.length, 1);
  assert.equal(fromSrt[0].text, '根轨迹分离点计算');

  assert.equal(normalizeSegments([{ start: 500, end: 520, text: '超出时长' }], 120).length, 0);
  assert.equal(asrStatus({}, null).configured, false);
  assert.equal(asrStatus({ ASR_BASE_URL: 'http://127.0.0.1:8000/v1' }).mode, 'openai-compatible');
});

test('无字幕视频 ASR 端到端闭环：转写落库 → 8/8 前五检索命中 → 重启持久化 → 时间点问答/出题 → FSRS 复习入队', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kf-video-asr-'));
  const videoId = randomUUID();
  await seedCaptionlessVideo(directory, videoId);

  const capturedPrompts = [];
  const complete = async (instruction, prompt, validate) => {
    capturedPrompts.push({ instruction, prompt: String(prompt) });
    if (instruction.includes('单选题')) {
      return validate({
        questions: [
          {
            prompt: '劳斯赫尔维茨稳定判据中，闭环系统稳定的充要条件是什么？',
            options: ['劳斯表第一列元素全为正数', '特征方程常数项为零', '开环增益必须小于1', '相频曲线始终为正'],
            answer: 0,
            explanation: '视频第 2 分 10 秒语音转写明确说明：第一列元素全为正数时闭环系统稳定。'
          },
          {
            prompt: '劳斯表是通过以下哪项系数构造的？',
            options: ['输入信号系数', '特征方程系数', '采样周期系数', '零点增益系数'],
            answer: 1,
            explanation: '视频语音转写指出：劳斯判据通过特征方程系数构造劳斯表。'
          },
          {
            prompt: '若劳斯表第一列出现负号变化，说明闭环系统处于什么状态？',
            options: ['绝对稳定', '存在右半平面极点而不稳定', '相位裕度无穷大', '零初始条件不成立'],
            answer: 1,
            explanation: '根据劳斯判据，第一列不全为正时闭环系统不稳定。'
          }
        ]
      });
    }
    return validate({
      answer: '根据视频第 2 分 10 秒的语音转写 [a1]，劳斯赫尔维茨稳定判据要求劳斯表第一列元素全部为正数。'
    });
  };

  let srv = await startServer(directory, {
    complete,
    transcribe: async () => ({
      segments: LECTURE_SEGMENTS,
      meta: { mode: 'custom-whisper', model: 'whisper-large-v3', language: 'zh' }
    })
  });

  try {
    // 1. 检查 /api/library 暴露 asrEnabled 且初始无字幕无转写
    const libBefore = await (await fetch(srv.base + '/api/library')).json();
    assert.equal(libBefore.asrEnabled, true);
    const vBefore = libBefore.items.find(i => i.id === videoId);
    assert.equal(vBefore.captions, 0);
    assert.equal(vBefore.transcript, 0);

    // 2. 触发 ASR 语音转写
    const trRes = await fetch(srv.base + `/api/media/${videoId}/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'zh' })
    });
    assert.equal(trRes.status, 200);
    const trData = await trRes.json();
    assert.equal(trData.segmentCount, 8);
    assert.equal(trData.transcript, 8);
    assert.equal(trData.hasText, true);

    // 3. 验收标准：8/8 查询在单资料检索与全局 FTS5 检索中均命中前五且定位正确时间窗
    let mediaTop5Hits = 0;
    let ftsTop5Hits = 0;
    for (const item of BENCHMARK_QUERIES) {
      const mRes = await (await fetch(srv.base + `/api/media/${videoId}/search?` + new URLSearchParams({ q: item.q, limit: '5' }))).json();
      const matchedMedia = mRes.results.some(h => h.start <= item.expectEnd && h.end >= item.expectStart && h.source === 'asr');
      if (matchedMedia) mediaTop5Hits++;

      const gRes = await (await fetch(srv.base + '/api/search?' + new URLSearchParams({ q: item.q, limit: '5' }))).json();
      const matchedFts = gRes.results.some(h => h.materialId === videoId && h.start <= item.expectEnd && h.end >= item.expectStart);
      if (matchedFts) ftsTop5Hits++;
    }
    assert.equal(mediaTop5Hits, 8, `单视频 ASR 检索应 8/8 命中前五，实际 ${mediaTop5Hits}/8`);
    assert.equal(ftsTop5Hits, 8, `全局 FTS5 检索应 8/8 命中前五，实际 ${ftsTop5Hits}/8`);

    // 4. 重启服务，验证转写片段与 FTS5 索引完整持久化
    await srv.close();
    srv = await startServer(directory, { complete });

    const persisted = await (await fetch(srv.base + `/api/media/${videoId}/transcript`)).json();
    assert.equal(persisted.source, 'asr');
    assert.equal(persisted.segments.length, 8);

    // 5. 当前时间点问答（textOnly 模式，无需 ffmpeg）：验证提示词携带「语音转写」与「第 X 分 Y 秒」
    const askRes = await fetch(srv.base + '/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: videoId,
        ids: [videoId],
        time: 145,
        question: '这里讲的劳斯判据稳定条件是什么？',
        learnerId: 'me',
        textOnly: true
      })
    });
    assert.equal(askRes.status, 200);
    const askData = await askRes.json();
    assert.match(askData.answer, /劳斯表第一列/);
    assert.ok(capturedPrompts.some(p => p.prompt.includes('语音转写') && p.prompt.includes('第 2 分') && p.prompt.includes('劳斯赫尔维茨稳定判据')));

    // 6. 出题 → 错题作答 → FSRS 复习队列联动
    const quizRes = await fetch(srv.base + '/api/quiz', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: videoId,
        ids: [videoId],
        time: 145,
        learnerId: 'me',
        textOnly: true
      })
    });
    assert.equal(quizRes.status, 200);
    const quizData = await quizRes.json();
    assert.equal(quizData.questions.length, 3);

    const attemptRes = await fetch(srv.base + '/api/attempt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quizId: quizData.uuid,
        answers: [2, 1, 1],
        learnerId: 'me'
      })
    });
    assert.equal(attemptRes.status, 200);
    const attemptData = await attemptRes.json();
    assert.equal(attemptData.score, 2);

    const queue = await (await fetch(srv.base + '/api/learner/review-queue?learnerId=me&includeUpcoming=1')).json();
    assert.ok(queue.items.length >= 1, '错题后应进入 FSRS 复习队列');
    assert.equal(queue.items[0].materialId, videoId);
  } finally {
    await srv.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('无 ASR 服务配置时支持直接导入 Whisper JSON / SRT 转写文本', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kf-video-asr-import-'));
  const videoId = randomUUID();
  await seedCaptionlessVideo(directory, videoId, '信号与系统.mp4', 180);
  const srv = await startServer(directory);
  try {
    const res = await fetch(srv.base + `/api/media/${videoId}/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: JSON.stringify({
          segments: [
            { start: 15, end: 42, text: '傅里叶变换将周期或非周期信号分解为不同频率的正弦分量。' }
          ]
        })
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.segmentCount, 1);

    const search = await (await fetch(srv.base + `/api/media/${videoId}/search?q=` + encodeURIComponent('傅里叶变换'))).json();
    assert.ok(search.results.length >= 1);
    assert.equal(search.results[0].source, 'asr');
  } finally {
    await srv.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  }
});
