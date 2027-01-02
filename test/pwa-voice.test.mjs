import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { makeServer } from '../server.mjs'
import { createVoiceInput, formatVoiceError, isVoiceSupported } from '../public/voice-input.js'

test('voice-input controller handles unsupported browsers, offline fallback, permission denial and live transcription', () => {
  // 1. Unsupported browser degrades cleanly without throwing
  const errors = []
  assert.equal(isVoiceSupported({}), false)
  const unsupported = createVoiceInput({ win: {}, onError: m => errors.push(m) })
  assert.equal(unsupported.supported, false)
  assert.equal(unsupported.start(), false)
  assert.match(errors[0], /不支持语音输入/)

  // 2. Fake SpeechRecognition implementation
  class MockSpeechRecognition {
    constructor() { MockSpeechRecognition.last = this }
    start() { this.onstart?.() }
    stop() { this.onend?.() }
  }

  // Offline check prevents broken network capture
  const offlineErrors = []
  const offline = createVoiceInput({
    win: { SpeechRecognition: MockSpeechRecognition, navigator: { onLine: false } },
    onError: m => offlineErrors.push(m)
  })
  assert.equal(offline.supported, true)
  assert.equal(offline.start(), false)
  assert.match(offlineErrors[0], /网络不可用/)

  // Live transcription: interim -> final -> result callback
  const interims = []
  const results = []
  const deniedErrors = []
  const ctrl = createVoiceInput({
    win: { webkitSpeechRecognition: MockSpeechRecognition, navigator: { onLine: true } },
    onInterim: t => interims.push(t),
    onResult: r => results.push(r),
    onError: m => deniedErrors.push(m)
  })
  assert.equal(ctrl.start(), true)
  assert.equal(ctrl.isListening(), true)

  const inst = MockSpeechRecognition.last
  assert.equal(inst.lang, 'zh-CN')
  inst.onresult({
    resultIndex: 0,
    results: [Object.assign([{ transcript: '这里为什么' }], { isFinal: false })]
  })
  assert.deepEqual(interims, ['这里为什么'])

  inst.onresult({
    resultIndex: 0,
    results: [Object.assign([{ transcript: '这里为什么要加零点' }], { isFinal: true })]
  })
  ctrl.stop()
  assert.equal(ctrl.isListening(), false)
  assert.deepEqual(results, [{
    transcript: '这里为什么要加零点',
    rawTranscript: '这里为什么要加零点',
    source: 'voice'
  }])

  // Permission denial maps to clear Chinese fallback hint
  assert.match(formatVoiceError('not-allowed'), /麦克风权限/)
  assert.equal(formatVoiceError('aborted'), '')
})

test('HTTP serves PWA Service Worker (/sw.js), voice module (/voice-input.js) and manifest cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowflow-pwa-'))
  const server = await makeServer({ directory: dir, aiEnabled: false })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`

  try {
    const sw = await fetch(base + '/sw.js')
    assert.equal(sw.status, 200)
    assert.match(sw.headers.get('content-type') || '', /javascript/)
    const swText = await sw.text()
    assert.match(swText, /knowflow-pocket-v1/)
    assert.match(swText, /\/api\//)

    const voice = await fetch(base + '/voice-input.js')
    assert.equal(voice.status, 200)
    assert.match(await voice.text(), /bindHoldToSpeak/)

    const mobileJs = await fetch(base + '/mobile.js')
    assert.equal(mobileJs.status, 200)
    assert.match(await mobileJs.text(), /serviceWorker\.register\('\/sw\.js'/)
  } finally {
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})
