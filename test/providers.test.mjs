import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configuredAI, createAI, textBlock, imageBlock } from '../legacy/ai.mjs';

const baseUrl = 'https://gateway.example/prefix/v1/';
const model = 'test-model';
const content = [textBlock('题目'), imageBlock(Buffer.from('jpg'))];
const validate = value => value.answer;

function mock(t, response) {
  let request;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    request = { url: String(url), ...options, body: JSON.parse(options.body) };
    return Response.json(response);
  });
  return () => request;
}

test('OpenAI compatible uses configured prefix and model, not DeepSeek options', async t => {
  const req = mock(t, { choices: [{ message: { content: '{"answer":"ok"}' } }] });
  const run = createAI({ protocol: 'openai', model, baseUrl, apiKey: 'custom' });
  assert.equal(await run('解题', content, validate), 'ok');
  assert.equal(req().url, baseUrl + 'chat/completions');
  assert.equal(req().headers.Authorization, 'Bearer custom');
  assert.equal(req().body.model, model);
  assert.equal(req().body.thinking, undefined);
  assert.deepEqual(req().body.messages[1].content, content);
  assert.equal(req().redirect, 'error');
});

test('Anthropic Messages adapts image blocks, system instruction and fenced JSON', async t => {
  const req = mock(t, { content: [{ type: 'thinking' }, { type: 'text', text: '```json\n{"answer":"ok"}\n```' }] });
  const run = createAI({ protocol: 'anthropic', model, baseUrl: baseUrl + 'messages', apiKey: 'custom' });
  assert.equal(await run('解题', content, validate), 'ok');
  assert.equal(req().url, baseUrl + 'messages');
  assert.equal(req().headers['x-api-key'], 'custom');
  assert.equal(req().headers['anthropic-version'], '2023-06-01');
  assert.match(req().body.system, /解题/);
  assert.deepEqual(req().body.messages[0].content[1], {
    type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'anBn' }
  });
});

test('legacy key is never reused by a custom endpoint', async t => {
  const req = mock(t, { choices: [{ message: { content: '{"answer":"ok"}' } }] });
  const env = { DEEPSEEK_API_KEY: 'legacy' };
  await configuredAI(env)('解题', 'test', validate);
  assert.equal(req().headers.Authorization, 'Bearer legacy');
  assert.equal(req().url, 'https://api.deepseek.com/chat/completions');
  await configuredAI({ ...env, AI_MODEL: model, AI_BASE_URL: baseUrl })('解题', 'test', validate);
  assert.equal(req().headers.Authorization, undefined);
  assert.equal(req().body.messages[1].content, 'test');
  assert.throws(() => createAI({ protocol: 'openai', model, baseUrl: 'file:///test' }), { status: 400 });
});
