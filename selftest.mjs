/**
 * 离线自测：用假的 fetch 验证三家适配器构造的请求与响应解析。
 *
 * 不联网、不需要密钥 —— 只检查「我们发出去的形状对不对」「回来的东西解析对不对」。
 * 运行：node selftest.mjs
 */

import assert from 'node:assert/strict'
import { providers } from './providers.js'

/** 记录每一次 fetch 调用，并按顺序返回预置响应。 */
function stubFetch(responses) {
  const calls = []
  let index = 0
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body })
    const next = responses[index++]
    if (next === undefined) throw new Error(`unexpected fetch #${index}: ${url}`)
    if (next.raw !== undefined) {
      return new Response(next.raw, { status: next.status ?? 200, headers: next.headers })
    }
    return new Response(JSON.stringify(next.json), {
      status: next.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  return calls
}

/** 流式响应：一段一段吐，用来测 chunked 拼接。 */
function stubStreamFetch(lines) {
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const encoder = new TextEncoder()
    const body = new ReadableStream({
      start(controller) {
        for (const line of lines) controller.enqueue(encoder.encode(line))
        controller.close()
      },
    })
    return new Response(body, { status: 200 })
  }
  return calls
}

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push(`PASS  ${name}`)
  } catch (error) {
    results.push(`FAIL  ${name}\n      ${error instanceof Error ? error.message : String(error)}`)
  }
}

// ---------------------------------------------------------------------------
// 字节
// ---------------------------------------------------------------------------

await test('字节生图：同步接口、Bearer、body 形状', async () => {
  const calls = stubFetch([{ json: { model: 'doubao-seedream-4-0-260415', data: [{ url: 'https://img/1.png', size: '2048x2048' }] } }])
  const out = await providers.bytedance.image({ arkApiKey: 'ARK' }, { prompt: '猫', size: '2K' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations')
  assert.equal(calls[0].init.headers.authorization, 'Bearer ARK')
  assert.deepEqual(calls[0].body, {
    model: 'doubao-seedream-4-0-260415',
    prompt: '猫',
    size: '2K',
    response_format: 'url',
    watermark: false,
  })
  assert.equal(out.url, 'https://img/1.png')
  assert.equal(out.kind, 'image')
})

await test('字节生视频：建任务 → 轮询 succeeded', async () => {
  const calls = stubFetch([
    { json: { id: 'cgt-1' } },
    { json: { status: 'running' } },
    { json: { status: 'succeeded', content: { video_url: 'https://v/1.mp4' } } },
  ])
  const started = await providers.bytedance.videoStart({ arkApiKey: 'ARK' }, { prompt: '跑', image: 'https://i/1.png' })
  assert.equal(started.taskId, 'cgt-1')
  assert.deepEqual(calls[0].body.content, [
    { type: 'text', text: '跑' },
    { type: 'image_url', image_url: { url: 'https://i/1.png' }, role: 'first_frame' },
  ])
  const mid = await providers.bytedance.videoPoll({ arkApiKey: 'ARK' }, 'cgt-1')
  assert.equal(mid.done, false)
  assert.equal(mid.status, 'running')
  const done = await providers.bytedance.videoPoll({ arkApiKey: 'ARK' }, 'cgt-1')
  assert.equal(done.done, true)
  assert.equal(done.url, 'https://v/1.mp4')
})

await test('字节语音合成：chunked 多行 JSON 要拼成一段音频', async () => {
  const calls = stubStreamFetch([
    JSON.stringify({ code: 0, data: Buffer.from('AAA').toString('base64') }) + '\n',
    JSON.stringify({ code: 0, data: Buffer.from('BBB').toString('base64') }) + '\n',
    JSON.stringify({ code: 20000000, data: null }) + '\n',
  ])
  const out = await providers.bytedance.tts({ speechApiKey: 'SPK' }, { text: '你好', speaker: 'zh_female_x' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.headers['X-Api-Key'], 'SPK')
  assert.equal(calls[0].init.headers['x-api-resource-id'], 'seed-tts-2.0')
  assert.equal(out.mime, 'audio/mpeg')
  assert.equal(Buffer.from(out.base64, 'base64').toString(), 'AAABBB')
})

await test('字节语音合成：中途错误码要抛出来', async () => {
  stubStreamFetch([JSON.stringify({ code: 3050, message: '音色不存在' }) + '\n'])
  await assert.rejects(
    () => providers.bytedance.tts({ speechApiKey: 'SPK' }, { text: '你好', speaker: 'bad' }),
    /音色不存在/,
  )
})

await test('字节语音合成：复刻音色用 seed-icl-2.0', async () => {
  const calls = stubStreamFetch([JSON.stringify({ code: 20000000 }) + '\n'])
  await assert.rejects(() => providers.bytedance.tts({ speechApiKey: 'SPK' }, { text: 'x', speaker: 'S_abc' }), /没有返回音频/)
  assert.equal(calls[0].init.headers['x-api-resource-id'], 'seed-icl-2.0')
})

await test('字节语音合成：旧版控制台改用 APPID + AccessToken 头', async () => {
  const calls = stubStreamFetch([JSON.stringify({ code: 20000000 }) + '\n'])
  await assert.rejects(
    () => providers.bytedance.tts({ speechAppId: 'APP', speechAccessToken: 'TOK' }, { text: 'x', speaker: 'v' }),
    /没有返回音频/,
  )
  assert.equal(calls[0].init.headers['X-Api-App-Id'], 'APP')
  assert.equal(calls[0].init.headers['X-Api-Access-Key'], 'TOK')
  assert.equal(calls[0].init.headers['X-Api-Key'], undefined)
})

await test('字节声音复刻：后付费音色固定 speaker_id=custom_speaker_id', async () => {
  const calls = stubFetch([{ json: { status: 2, speaker_id: 'custom_speaker_id' } }])
  const out = await providers.bytedance.voiceStart({ speechApiKey: 'SPK' }, {
    audioBase64: 'QUJD',
    customSpeakerId: 'my_voice_01',
    format: 'wav',
  })
  assert.equal(calls[0].url, 'https://openspeech.bytedance.com/api/v3/tts/voice_clone')
  assert.equal(calls[0].body.speaker_id, 'custom_speaker_id')
  assert.equal(calls[0].body.custom_speaker_id, 'my_voice_01')
  assert.equal(calls[0].body.audio.data, 'QUJD')
  assert.equal(out.taskId, 'custom_speaker_id')
  assert.equal(out.status, 'success')
})

await test('字节声音复刻：预付费槽位直接写 speaker_id', async () => {
  const calls = stubFetch([{ json: { status: 1, speaker_id: 'S_abc123' } }])
  await providers.bytedance.voiceStart({ speechApiKey: 'SPK' }, { audioBase64: 'QUJD', speakerId: 'S_abc123' })
  assert.equal(calls[0].body.speaker_id, 'S_abc123')
  assert.equal(calls[0].body.custom_speaker_id, undefined)
})

await test('字节声音复刻：status=2 与 4 都算可用', async () => {
  stubFetch([{ json: { status: 4, speaker_status: [{ demo_audio: 'https://d.mp3' }] } }])
  const out = await providers.bytedance.voicePoll({ speechApiKey: 'SPK' }, 'S_x')
  assert.equal(out.done, true)
  assert.equal(out.status, 'active')
  assert.equal(out.meta.demoAudio, 'https://d.mp3')
})

// ---------------------------------------------------------------------------
// 阿里
// ---------------------------------------------------------------------------

await test('阿里生图：异步建任务 + 轮询，尺寸用星号', async () => {
  const calls = stubFetch([
    { json: { output: { task_id: 't1', task_status: 'PENDING' } } },
    { json: { output: { task_status: 'SUCCEEDED', results: [{ url: 'https://img/1.png' }, { url: 'https://img/2.png' }] } } },
  ])
  const out = await providers.aliyun.image({ dashscopeApiKey: 'DS' }, { prompt: '花店', n: 2 })
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis')
  assert.equal(calls[0].init.headers['x-dashscope-async'], 'enable')
  assert.equal(calls[0].body.parameters.size, '1280*1280')
  assert.equal(calls[1].init.headers['x-dashscope-async'], undefined)
  assert.equal(out.url, 'https://img/1.png')
  assert.deepEqual(out.extraUrls, ['https://img/2.png'])
})

await test('阿里生视频：resolution + ratio，不是 size', async () => {
  const calls = stubFetch([{ json: { output: { task_id: 't2' } } }])
  const out = await providers.aliyun.videoStart({ dashscopeApiKey: 'DS' }, { prompt: '跑', duration: 10 })
  assert.equal(calls[0].init.headers['x-dashscope-async'], 'enable')
  assert.equal(calls[0].body.parameters.resolution, '720P')
  assert.equal(calls[0].body.parameters.ratio, '16:9')
  assert.equal(calls[0].body.parameters.duration, 10)
  assert.equal(calls[0].body.parameters.size, undefined)
  assert.equal(out.taskId, 't2')
})

await test('阿里声音复刻：CosyVoice 族走 create_voice 并返回 voice_id', async () => {
  const calls = stubFetch([{ json: { output: { voice_id: 'cosyvoice-v3-plus-myvoice-abc' } } }])
  const out = await providers.aliyun.voiceStart({ dashscopeApiKey: 'DS' }, {
    audioUrl: 'https://a.wav',
    targetModel: 'cosyvoice-v3-plus',
    customSpeakerId: 'myvoice',
  })
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization')
  assert.equal(calls[0].body.model, 'voice-enrollment')
  assert.equal(calls[0].body.input.action, 'create_voice')
  assert.equal(calls[0].body.input.prefix, 'myvoice')
  assert.equal(calls[0].body.input.audio, 'https://a.wav')
  assert.equal(out.done, true)
  assert.equal(out.taskId, 'cosyvoice-v3-plus-myvoice-abc')
})

await test('阿里声音复刻：Omni 族走 create 并返回 voice', async () => {
  const calls = stubFetch([{ json: { output: { voice: 'qwen-omni-vc-x' } } }])
  const out = await providers.aliyun.voiceStart({ dashscopeApiKey: 'DS' }, {
    audioBase64: 'QUJD',
    mime: 'audio/wav',
    targetModel: 'qwen3.8-omni-flash-realtime',
    customSpeakerId: 'cn',
  })
  assert.equal(calls[0].body.model, 'qwen-voice-enrollment')
  assert.equal(calls[0].body.input.action, 'create')
  assert.equal(calls[0].body.input.audio.data, 'data:audio/wav;base64,QUJD')
  assert.equal(out.taskId, 'qwen-omni-vc-x')
})

await test('阿里语音合成：CosyVoice 走 SpeechSynthesizer 并取回音频', async () => {
  const calls = stubFetch([
    { json: { output: { audio: { url: 'https://a/1.mp3' } } } },
    { raw: 'AUDIO' },
  ])
  const out = await providers.aliyun.tts({ dashscopeApiKey: 'DS' }, { text: '你好', format: 'mp3' })
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer')
  assert.equal(calls[0].body.input.voice, 'longanyang')
  assert.equal(calls[0].body.input.rate, 1)
  assert.equal(calls[1].url, 'https://a/1.mp3')
  assert.equal(Buffer.from(out.base64, 'base64').toString(), 'AUDIO')
})

await test('阿里语音合成：qwen3-tts 走 multimodal-generation', async () => {
  const calls = stubFetch([
    { json: { output: { audio: { url: 'https://a/2.wav' } } } },
    { raw: 'WAV' },
  ])
  await providers.aliyun.tts({ dashscopeApiKey: 'DS' }, { text: '你好', model: 'qwen3-tts-flash' })
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation')
  assert.equal(calls[0].body.input.voice, 'Cherry')
})

// ---------------------------------------------------------------------------
// MiniMax
// ---------------------------------------------------------------------------

await test('MiniMax 生图：api.minimax.cn，图片在 data.image_urls', async () => {
  const calls = stubFetch([{ json: { data: { image_urls: ['https://i/1.png', 'https://i/2.png'] }, base_resp: { status_code: 0 } } }])
  const out = await providers.minimax.image({ minimaxApiKey: 'MM' }, { prompt: '猫', n: 2 })
  assert.equal(calls[0].url, 'https://api.minimax.cn/v1/image_generation')
  assert.equal(calls[0].init.headers.authorization, 'Bearer MM')
  assert.equal(out.url, 'https://i/1.png')
  assert.deepEqual(out.extraUrls, ['https://i/2.png'])
})

await test('MiniMax 生图：base_resp 非 0 要报错', async () => {
  stubFetch([{ json: { base_resp: { status_code: 1004, status_msg: '鉴权失败' }, data: {} } }])
  await assert.rejects(() => providers.minimax.image({ minimaxApiKey: 'BAD' }, { prompt: 'x' }), /鉴权失败/)
})

await test('MiniMax 生视频：轮询 Success 后还要换下载地址', async () => {
  const calls = stubFetch([
    { json: { task_id: 't9', base_resp: { status_code: 0 } } },
    { json: { status: 'Processing', base_resp: { status_code: 0 } } },
    { json: { status: 'Success', file_id: 'f9', base_resp: { status_code: 0 } } },
    { json: { file: { download_url: 'https://v/9.mp4' }, base_resp: { status_code: 0 } } },
  ])
  const started = await providers.minimax.videoStart({ minimaxApiKey: 'MM' }, { prompt: '跑' })
  assert.equal(started.taskId, 't9')
  const mid = await providers.minimax.videoPoll({ minimaxApiKey: 'MM' }, 't9')
  assert.equal(mid.done, false)
  const done = await providers.minimax.videoPoll({ minimaxApiKey: 'MM' }, 't9')
  assert.equal(done.done, true)
  assert.equal(done.url, 'https://v/9.mp4')
  assert.match(calls[3].url, /\/v1\/files\/retrieve\?file_id=f9$/)
})

await test('MiniMax 语音合成：hex 音频要解码', async () => {
  const calls = stubFetch([{ json: { data: { audio: Buffer.from('HELLO').toString('hex'), status: 2 }, base_resp: { status_code: 0 } } }])
  const out = await providers.minimax.tts({ minimaxApiKey: 'MM' }, { text: '你好' })
  assert.equal(calls[0].url, 'https://api.minimax.cn/v1/t2a_v2')
  assert.equal(calls[0].body.output_format, 'hex')
  assert.equal(calls[0].body.voice_setting.voice_id, 'male-qn-qingse')
  assert.equal(Buffer.from(out.base64, 'base64').toString(), 'HELLO')
})

await test('MiniMax 声音复刻：先上传拿 int64 file_id，再 clone', async () => {
  const calls = stubFetch([
    { json: { file: { file_id: 123456789012345680 }, base_resp: { status_code: 0 } } },
    { json: { demo_audio: 'https://d.mp3', base_resp: { status_code: 0 } } },
  ])
  const out = await providers.minimax.voiceStart(
    { minimaxApiKey: 'MM' },
    { audioBase64: 'QUJD', mime: 'audio/wav', fileName: 'a.wav', voiceId: 'MyVoice001', demoText: '试听' },
  )
  assert.equal(calls[0].url, 'https://api.minimax.cn/v1/files/upload')
  assert.ok(calls[0].init.body instanceof FormData)
  assert.equal(calls[1].url, 'https://api.minimax.cn/v1/voice_clone')
  assert.equal(calls[1].body.file_id, 123456789012345680)
  assert.equal(calls[1].body.voice_id, 'MyVoice001')
  assert.equal(calls[1].body.text, '试听')
  assert.equal(out.taskId, 'MyVoice001')
})

// ---------------------------------------------------------------------------

await test('能力矩阵覆盖三家 × 四项', async () => {
  const matrix = Object.fromEntries([['image'], ['video'], ['tts'], ['voiceClone']].map(([k]) => [k, providers[k]]))
  void matrix
  const ids = Object.keys(providers).sort()
  assert.deepEqual(ids, ['aliyun', 'bytedance', 'minimax'])
  for (const provider of Object.values(providers)) {
    assert.deepEqual(provider.capabilities, ['image', 'video', 'tts', 'voiceClone'])
  }
})

await test('configured() 反映密钥是否齐备', async () => {
  assert.deepEqual(providers.bytedance.configured({ arkApiKey: 'x' }), {
    image: true, video: true, tts: false, voiceClone: false,
  })
  assert.deepEqual(providers.bytedance.configured({ speechAppId: 'a', speechAccessToken: 'b' }), {
    image: false, video: false, tts: true, voiceClone: true,
  })
  assert.deepEqual(providers.minimax.configured({}), {
    image: false, video: false, tts: false, voiceClone: false,
  })
})

console.log(results.join('\n'))
const failed = results.filter(row => row.startsWith('FAIL')).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed === 0 ? 0 : 1)
