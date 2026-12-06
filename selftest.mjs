/**
 * 离线自测：用假的 fetch 验证三家适配器构造的请求与响应解析。
 *
 * 不联网、不需要密钥 —— 只检查「我们发出去的形状对不对」「回来的东西解析对不对」。
 * 运行：node selftest.mjs
 */

import assert from 'node:assert/strict'
import { validateImageArgs, validateTtsArgs, validateVideoArgs } from './index.js'
import { BYTEDANCE_DEFAULT_VOICE, BYTEDANCE_SYSTEM_VOICES, MINIMAX_DEFAULT_VOICE, MINIMAX_SYSTEM_VOICES, providers } from './providers.js'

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
    calls.push({
      url: String(url),
      init,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
    })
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
  const calls = stubFetch([{ json: { model: 'doubao-seedream-5-5-261028', data: [{ url: 'https://img/1.png', size: '2048x2048' }] } }])
  const out = await providers.bytedance.image({ arkApiKey: 'ARK' }, { prompt: '猫', size: '2K' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations')
  assert.equal(calls[0].init.headers.authorization, 'Bearer ARK')
  assert.deepEqual(calls[0].body, {
    model: 'doubao-seedream-5-5-261028',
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

await test('字节语音 3.0：走新域名新路径，音色进 URL、model_id 进 body，JSONL 拼音频', async () => {
  const calls = stubStreamFetch([
    JSON.stringify({ event: 'ready', session_id: 's1' }) + '\n',
    JSON.stringify({ event: 'audio', audio: Buffer.from('AAA').toString('base64') }) + '\n',
    JSON.stringify({ event: 'audio', audio: Buffer.from('BBB').toString('base64') }) + '\n',
    JSON.stringify({ event: 'final', is_final: true, reason: 'TTS_STREAM_FINAL_REASON_CLOSED' }) + '\n',
  ])
  const out = await providers.bytedance.tts(
    { speechApiKey: 'SPK' },
    { text: '你好', speaker: 'multi_female_jiaochuannv_v3_uranus_bigtts', model: 'seed-tts-3.0', format: 'mp3', speed: 1.2 },
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://voice.cn-beijing.volces.com/api/v3/text-to-speech/multi_female_jiaochuannv_v3_uranus_bigtts/streaming')
  assert.equal(calls[0].init.headers['x-api-key'], 'SPK')
  // 3.0 不再用 X-Api-Resource-Id 选模型，这个头必须消失（它没有 seed-tts-3.0 取值，带着会 403）。
  assert.equal(calls[0].init.headers['x-api-resource-id'], undefined)
  assert.equal(calls[0].init.headers['X-Api-Resource-Id'], undefined)
  // 上游 3.0 协议的 model_id 带 doubao- 前缀，目录里的内部 ID（seed-tts-3.0）要被映射过去。
  assert.equal(calls[0].body.model_id, 'doubao-seed-tts-3.0')
  assert.equal(calls[0].body.text, '你好')
  assert.equal(calls[0].body.speaker, undefined)
  assert.deepEqual(calls[0].body.voice_settings, { speed: 1.2 })
  assert.equal(calls[0].body.output_format.format, 'mp3')
  assert.equal(out.mime, 'audio/mpeg')
  assert.equal(Buffer.from(out.base64, 'base64').toString(), 'AAABBB')
})

await test('字节语音 3.0：音色 ID 含特殊字符要编码成单个路径段', async () => {
  const calls = stubStreamFetch([JSON.stringify({ event: 'final', is_final: true }) + '\n'])
  await assert.rejects(
    () => providers.bytedance.tts({ speechApiKey: 'SPK' }, { text: 'x', speaker: 'a/b c', model: 'seed-tts-3.0' }),
    /没有返回音频/,
  )
  assert.ok(calls[0].url.includes('/text-to-speech/a%2Fb%20c/streaming'), calls[0].url)
})

await test('字节语音 3.0：鉴权失败要把上游错误码翻译出来，而不是裸 403', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({ event: 'error', error: { code: 'forbidden', message: 'no permission' } }),
    { status: 403 },
  )
  await assert.rejects(
    () => providers.bytedance.tts({ speechApiKey: 'BAD' }, { text: 'x', speaker: 'v', model: 'seed-tts-3.0' }),
    error => /403/.test(error.message) && /forbidden/.test(error.message) && /SPEECH_API_KEY/.test(error.message),
  )
})

await test('字节语音 3.0：流里的 error 事件要抛出来', async () => {
  stubStreamFetch([
    JSON.stringify({ event: 'audio', audio: Buffer.from('AAA').toString('base64') }) + '\n',
    JSON.stringify({ event: 'error', error: { code: 'voice_access_denied', message: '无权使用该音色' } }) + '\n',
  ])
  await assert.rejects(
    () => providers.bytedance.tts({ speechApiKey: 'SPK' }, { text: 'x', speaker: 'v', model: 'seed-tts-3.0' }),
    /无权使用该音色/,
  )
})

await test('字节语音 2.0（旧协议）：chunked 多行 JSON 要拼成一段音频，resource id 为 seed-tts-2.0', async () => {
  const calls = stubStreamFetch([
    JSON.stringify({ code: 0, data: Buffer.from('AAA').toString('base64') }) + '\n',
    JSON.stringify({ code: 0, data: Buffer.from('BBB').toString('base64') }) + '\n',
    JSON.stringify({ code: 20000000, data: null }) + '\n',
  ])
  const out = await providers.bytedance.tts({ speechApiKey: 'SPK' }, { text: '你好', speaker: 'zh_female_x', model: 'seed-tts-2.0' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://openspeech.bytedance.com/api/v3/tts/unidirectional')
  assert.equal(calls[0].init.headers['X-Api-Key'], 'SPK')
  assert.equal(calls[0].init.headers['x-api-resource-id'], 'seed-tts-2.0')
  assert.equal(out.mime, 'audio/mpeg')
  assert.equal(Buffer.from(out.base64, 'base64').toString(), 'AAABBB')
})

await test('字节语音 3.0：S_ 开头的复刻音色不走 3.0 新协议，仍走 unidirectional + seed-icl', async () => {
  const calls = stubStreamFetch([JSON.stringify({ code: 20000000 }) + '\n'])
  await assert.rejects(
    () => providers.bytedance.tts({ speechApiKey: 'SPK' }, { text: 'x', speaker: 'S_abc', model: 'seed-tts-3.0' }),
    /没有返回音频/,
  )
  assert.equal(calls[0].url, 'https://openspeech.bytedance.com/api/v3/tts/unidirectional')
  assert.equal(calls[0].init.headers['x-api-resource-id'], 'seed-icl-2.0')
})

await test('字节音色目录：只含官方简体中文，无方言与外语，默认娇喘女', async () => {
  assert.equal(BYTEDANCE_DEFAULT_VOICE, 'multi_female_jiaochuannv_v3_uranus_bigtts')
  assert.ok(BYTEDANCE_SYSTEM_VOICES.length >= 30, `音色数量异常：${BYTEDANCE_SYSTEM_VOICES.length}`)
  // ID 唯一，且全部是 3.0 系列 voice_type。
  const ids = BYTEDANCE_SYSTEM_VOICES.map(v => v.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) assert.match(id, /_v3_uranus_bigtts$/)
  // 全部声明受 seed-tts-3.0 支持。
  for (const v of BYTEDANCE_SYSTEM_VOICES) assert.ok(v.models.includes('seed-tts-3.0'), `${v.id} 未声明支持 seed-tts-3.0`)
  // 方言（粤语 / 长沙话 / 河南话 / 四川话 / 闽南话等）必须被排除。
  const dialectIds = [
    'multi_female_changshadialectfemalevoicedb_1_v3_uranus_bigtts',
    'multi_male_cantonesemalevoicedb_3_v3_uranus_bigtts',
    'multi_female_henandialectfemalevoicedb_1_v3_uranus_bigtts',
    'multi_female_sichuandialectfemalevoicedb_3_v3_uranus_bigtts',
    'multi_female_cantonesefemalevoicedb_4_v3_uranus_bigtts',
  ]
  for (const id of dialectIds) assert.ok(!ids.includes(id), `方言音色不应出现：${id}`)
  // 英文音色必须被排除。
  const englishIds = [
    'multi_male_jamie_v3_uranus_bigtts', 'multi_female_sarah_v3_uranus_bigtts',
    'multi_male_kevin_v3_uranus_bigtts', 'multi_male_mpho_v3_uranus_bigtts',
  ]
  for (const id of englishIds) assert.ok(!ids.includes(id), `英文音色不应出现：${id}`)
  // 默认音色必须在目录里。
  assert.ok(ids.includes(BYTEDANCE_DEFAULT_VOICE))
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

await test('字节语音合成：旧版控制台凭证已移除，不再发 APPID + AccessToken 头', async () => {
  // 目录里唯一的语音模型是 seed-tts-3.0，它只认 X-Api-Key。旧版那对值已不再支持：
  // 既不该出现在请求头里，也不该让 configured() 报告语音可用（否则界面显示「已配置」却必然 401）。
  const calls = stubStreamFetch([JSON.stringify({ code: 20000000 }) + '\n'])
  await assert.rejects(
    () => providers.bytedance.tts({ speechAppId: 'APP', speechAccessToken: 'TOK' }, { text: 'x', speaker: 'v' }),
    /没有返回音频/,
  )
  assert.equal(calls[0].init.headers['X-Api-App-Id'], undefined)
  assert.equal(calls[0].init.headers['X-Api-Access-Key'], undefined)
  assert.deepEqual(
    providers.bytedance.configured({ speechAppId: 'a', speechAccessToken: 'b' }),
    { image: false, video: false, tts: false, voiceClone: false },
  )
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

await test('阿里生图：走 multimodal-generation 同步接口，size 用星号、content 先 image 后 text', async () => {
  const calls = stubFetch([{ json: { output: { choices: [{ message: { role: 'assistant', content: [{ image: 'https://img.example/a.png' }, { image: 'https://img.example/b.png' }] } }] } } }])
  const result = await providers.aliyun.image({ dashscopeApiKey: 'DS' }, { prompt: '花店', size: '1280x960', image: 'https://ref.example/r.png', n: 2 })
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation')
  assert.equal(calls[0].init.headers['x-dashscope-async'], undefined)
  assert.equal(calls[0].body.model, 'qwen-image-3.0-pro')
  assert.equal(calls[0].body.parameters.size, '1280*960')
  assert.deepEqual(calls[0].body.input.messages[0].content, [{ image: 'https://ref.example/r.png' }, { text: '花店' }])
  assert.equal(result.url, 'https://img.example/a.png')
  assert.deepEqual(result.extraUrls, ['https://img.example/b.png'])
})

await test('阿里生图：quality 档位 1K/2K 归一成具体像素，非法面积夹到边界内', async () => {
  const calls = stubFetch([
    { json: { output: { choices: [{ message: { content: [{ image: 'https://img/1.png' }] } }] } } },
    { json: { output: { choices: [{ message: { content: [{ image: 'https://img/1.png' }] } }] } } },
    { json: { output: { choices: [{ message: { content: [{ image: 'https://img/1.png' }] } }] } } },
  ])
  const keys = { dashscopeApiKey: 'DS' }
  await providers.aliyun.image(keys, { prompt: 'a', size: '1K' })
  await providers.aliyun.image(keys, { prompt: 'a', size: '2K' })
  await providers.aliyun.image(keys, { prompt: 'a', size: '3072*3072' })
  assert.equal(calls[0].body.parameters.size, '1024*1024')
  assert.equal(calls[1].body.parameters.size, '2048*2048')
  // 3072² 超上限，按比例缩到面积恰好 ≤ 2560²
  assert.equal(calls[2].body.parameters.size, '2560*2560')
})

await test('阿里生视频：resolution + ratio，不是 size', async () => {
  const calls = stubFetch([{ json: { output: { task_id: 't2' } } }])
  const out = await providers.aliyun.videoStart({ dashscopeApiKey: 'DS' }, { prompt: '跑', duration: 10, model: 'wan3.0-video' })
  assert.equal(calls[0].init.headers['x-dashscope-async'], 'enable')
  assert.equal(calls[0].body.model, 'wan3.0-video')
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

await test('阿里音色列表：list_voice 按target_model 过滤，只保留有 voice_id 的', async () => {
  const calls = stubFetch([{ json: { output: { voice_list: [
    { voice_id: 'cosyvoice-v3.5-plus-a-1', target_model: 'cosyvoice-v3.5-plus', status: 'OK', gmt_create: '2026-11-01 10:00:00' },
    { voice_id: 'cosyvoice-v3.5-flash-b-2', target_model: 'cosyvoice-v3.5-flash', status: 'OK', gmt_create: '2026-11-02 10:00:00' },
    { target_model: 'cosyvoice-v3.5-plus', status: 'OK' },
  ] } } }])
  const list = await providers.aliyun.listVoices({ dashscopeApiKey: 'DS' }, 'cosyvoice-v3.5-plus')
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization')
  assert.equal(calls[0].body.model, 'voice-enrollment')
  assert.equal(calls[0].body.input.action, 'list_voice')
  assert.equal(list.length, 1)
  assert.equal(list[0].id, 'cosyvoice-v3.5-plus-a-1')
})

await test('阿里语音合成：CosyVoice 走 SpeechSynthesizer 并取回音频', async () => {
  const calls = stubFetch([
    { json: { output: { audio: { url: 'https://a/1.mp3' } } } },
    { raw: 'AUDIO' },
  ])
  const out = await providers.aliyun.tts({ dashscopeApiKey: 'DS' }, { text: '你好', format: 'mp3' })
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer')
  assert.equal(calls[0].body.input.voice, 'longqiang_v3')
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

await test('MiniMax 生图：H3-Image 走 /v1/images/generations，图片在 data[].url', async () => {
  const calls = stubFetch([{ json: { data: [{ url: 'https://i/1.png', size: '2720x1536' }, { url: 'https://i/2.png' }] } }])
  const out = await providers.minimax.image({ minimaxApiKey: 'MM' }, { prompt: '猫', n: 2, aspectRatio: '16:9', area: '2K' })
  assert.equal(calls[0].url, 'https://api.minimax.cn/v1/images/generations')
  assert.equal(calls[0].init.headers.authorization, 'Bearer MM')
  assert.equal(calls[0].body.model, 'MiniMax-H3-Image')
  assert.equal(calls[0].body.aspect_ratio, '16:9')
  assert.equal(calls[0].body.area, '2K')
  assert.equal(calls[0].body.n, 2)
  assert.equal(out.url, 'https://i/1.png')
  assert.deepEqual(out.extraUrls, ['https://i/2.png'])
  assert.equal(out.meta.size, '2720x1536')
})

await test('MiniMax 生图：给了具体 size 就不能再带 aspect_ratio / area（否则上游 400）', async () => {
  const calls = stubFetch([{ json: { data: [{ url: 'https://i/1.png' }] } }])
  await providers.minimax.image({ minimaxApiKey: 'MM' }, { prompt: '猫', size: '1024*1024', aspectRatio: '16:9', area: '2K' })
  assert.equal(calls[0].body.size, '1024x1024')
  assert.equal(calls[0].body.aspect_ratio, undefined)
  assert.equal(calls[0].body.area, undefined)
})

await test('MiniMax 生图：只要有一张成功就是 200，必须逐项看 data[].error', async () => {
  stubFetch([{ json: { data: [{ error: { code: '1027', message: 'output image failed content safety check' } }] } }])
  await assert.rejects(
    () => providers.minimax.image({ minimaxApiKey: 'MM' }, { prompt: '猫' }),
    /content safety check/,
  )
})

await test('MiniMax 生图：部分成功时只回成功的那几张', async () => {
  stubFetch([{ json: { data: [{ error: { code: '1027', message: 'failed' } }, { url: 'https://i/ok.png' }] } }])
  const out = await providers.minimax.image({ minimaxApiKey: 'MM' }, { prompt: '猫', n: 2 })
  assert.equal(out.url, 'https://i/ok.png')
  assert.deepEqual(out.extraUrls, [])
})

await test('MiniMax 生视频：H3 走 /v2 多模态 content[]，成功后直接给 task.content.url', async () => {
  const calls = stubFetch([
    { json: { task_id: 't9' } },
    { json: { task: { status: 'running' } } },
    { json: { task: { status: 'succeeded', content: { url: 'https://v/9.mp4' } } } },
  ])
  const started = await providers.minimax.videoStart({ minimaxApiKey: 'MM' }, { prompt: '跑', duration: 6, resolution: '2K', ratio: '16:9' })
  assert.equal(started.taskId, 't9')
  assert.equal(calls[0].url, 'https://api.minimax.cn/v2/video_generation')
  assert.equal(calls[0].body.model, 'MiniMax-H3')
  assert.deepEqual(calls[0].body.content, [{ type: 'text', text: '跑' }])
  assert.equal(calls[0].body.resolution, '2K')
  assert.equal(calls[0].body.duration, 6)
  assert.equal(calls[0].body.ratio, '16:9')
  const mid = await providers.minimax.videoPoll({ minimaxApiKey: 'MM' }, 't9')
  assert.equal(mid.done, false)
  assert.equal(calls[1].url, 'https://api.minimax.cn/v2/query/video_generation/t9')
  const done = await providers.minimax.videoPoll({ minimaxApiKey: 'MM' }, 't9')
  assert.equal(done.done, true)
  assert.equal(done.url, 'https://v/9.mp4')
  // v2 不再需要「file_id 再换下载地址」那一步。
  assert.equal(calls.length, 3)
})

await test('MiniMax 生视频：图生视频 ratio 恒为 adaptive，文生视频不能 adaptive', async () => {
  const calls = stubFetch([{ json: { task_id: 'a' } }, { json: { task_id: 'b' } }])
  await providers.minimax.videoStart({ minimaxApiKey: 'MM' }, { prompt: 'x', image: 'https://i/1.png', ratio: '16:9' })
  assert.equal(calls[0].body.ratio, 'adaptive')
  assert.deepEqual(calls[0].body.content[1], { type: 'image_url', image_url: { url: 'https://i/1.png' }, role: 'first_frame' })
  await providers.minimax.videoStart({ minimaxApiKey: 'MM' }, { prompt: 'x', ratio: 'adaptive' })
  assert.equal(calls[1].body.ratio, '16:9')
})

await test('MiniMax 生视频：时长夹到 4~15、旧清晰度档位折算到 768P / 2K', async () => {
  const calls = stubFetch([{ json: { task_id: 'a' } }, { json: { task_id: 'b' } }, { json: { task_id: 'c' } }])
  await providers.minimax.videoStart({ minimaxApiKey: 'MM' }, { prompt: 'x', duration: 2, resolution: '1080P' })
  assert.equal(calls[0].body.duration, 4)
  assert.equal(calls[0].body.resolution, '2K')
  await providers.minimax.videoStart({ minimaxApiKey: 'MM' }, { prompt: 'x', duration: 40, resolution: '480P' })
  assert.equal(calls[1].body.duration, 15)
  assert.equal(calls[1].body.resolution, '768P')
  await providers.minimax.videoStart({ minimaxApiKey: 'MM' }, { prompt: 'x', duration: 7, resolution: '768P' })
  assert.equal(calls[2].body.duration, 7)
  assert.equal(calls[2].body.resolution, '768P')
})

await test('MiniMax 生视频：failed 要把上游原因带出来', async () => {
  stubFetch([{ json: { task: { status: 'failed', error: { message: '视频内容涉及敏感信息' } } } }])
  const r = await providers.minimax.videoPoll({ minimaxApiKey: 'MM' }, 't1')
  assert.equal(r.failed, true)
  assert.match(r.error, /敏感信息/)
})

await test('MiniMax 生视频：查询拿不到状态时立刻报错，不再空转到超时', async () => {
  // 查询接口返回了 200 但响应体里没有 task.status —— 以前会被当成 queued，
  // 外层一路轮询到 540 秒死线，最后只报「等待出片超时」，真正的失败原因全丢。
  stubFetch([{ json: { something_else: true } }])
  await assert.rejects(
    () => providers.minimax.videoPoll({ minimaxApiKey: 'MM' }, 't1'),
    /查询任务状态失败/,
  )
})

await test('MiniMax 生视频：上游错误体要冒成可读错误（v2 OpenAI 风格）', async () => {
  stubFetch([{ json: { type: 'error', error: { type: 'authorized_error', message: 'login fail (1004)' } } }])
  await assert.rejects(
    () => providers.minimax.videoPoll({ minimaxApiKey: 'BAD' }, 't1'),
    /login fail/,
  )
  stubFetch([{ json: { base_resp: { status_code: 1008, status_msg: '余额不足' } } }])
  await assert.rejects(
    () => providers.minimax.videoStart({ minimaxApiKey: 'MM' }, { prompt: 'x' }),
    /余额不足/,
  )
})

await test('MiniMax 生视频：canceled / expired 也算终态失败', async () => {
  for (const status of ['canceled', 'expired']) {
    stubFetch([{ json: { task: { status, error: { message: '任务已终止' } } } }])
    const r = await providers.minimax.videoPoll({ minimaxApiKey: 'MM' }, 't1')
    assert.equal(r.failed, true, status)
  }
})

await test('MiniMax 音色目录：只含中文普通话，无粤语与外语，默认温暖闺蜜', async () => {
  assert.equal(MINIMAX_DEFAULT_VOICE, 'Chinese (Mandarin)_Warm_Bestie')
  assert.ok(MINIMAX_SYSTEM_VOICES.length >= 50, `音色数量异常：${MINIMAX_SYSTEM_VOICES.length}`)
  const ids = MINIMAX_SYSTEM_VOICES.map(v => v.id)
  assert.equal(new Set(ids).size, ids.length)
  // 粤语与外语音色必须被排除。
  const banned = [
    'Cantonese_ProfessionalHost（F)', 'Cantonese_GentleLady', 'Cantonese_PlayfulMan',
    'Santa_Claus', 'English_Trustworthy_Man', 'Japanese_IntellectualSenior',
    'Korean_SweetGirl', 'Spanish_SereneWoman', 'French_Male_Speech_New',
  ]
  for (const id of banned) assert.ok(!ids.includes(id), `非普通话音色不应出现：${id}`)
  // 默认音色必须在目录里，且两个 speech-2.8 模型都支持它。
  const def = MINIMAX_SYSTEM_VOICES.find(v => v.id === MINIMAX_DEFAULT_VOICE)
  assert.ok(def !== undefined)
  assert.ok(def.models.includes('speech-2.8-hd') && def.models.includes('speech-2.8-turbo'))
  // 全部音色都声明受两个 speech-2.8 模型支持。
  for (const v of MINIMAX_SYSTEM_VOICES) {
    assert.ok(v.models.includes('speech-2.8-hd') && v.models.includes('speech-2.8-turbo'), `${v.id} 未声明支持 speech-2.8`)
  }
})

await test('MiniMax 语音合成：hex 音频要解码，默认音色为温暖闺蜜', async () => {
  const calls = stubFetch([{ json: { data: { audio: Buffer.from('HELLO').toString('hex'), status: 2 }, base_resp: { status_code: 0 } } }])
  const out = await providers.minimax.tts({ minimaxApiKey: 'MM' }, { text: '你好' })
  assert.equal(calls[0].url, 'https://api.minimax.cn/v1/t2a_v2')
  assert.equal(calls[0].body.output_format, 'hex')
  assert.equal(calls[0].body.model, 'speech-2.8-hd')
  assert.equal(calls[0].body.voice_setting.voice_id, 'Chinese (Mandarin)_Warm_Bestie')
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
// 参数校验
//
// 这些函数是模块级纯函数，直接从 index.js import。它们决定「弹窗要不要弹、弹什么」，
// 所以重点测边界与建议值：写错一个上限，用户就会在不知情的情况下多花钱或拿错档位。
// ---------------------------------------------------------------------------

await test('视频校验：MiniMax 3 秒低于下限，建议 4', async () => {
  const issues = validateVideoArgs({ providerId: 'minimax', model: 'MiniMax-H3', duration: 3 })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].field, 'duration')
  assert.equal(issues[0].suggestion, 4)
})

await test('视频校验：MiniMax 20 秒超出上限，建议 15', async () => {
  const issues = validateVideoArgs({ providerId: 'minimax', model: 'MiniMax-H3', duration: 20 })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].suggestion, 15)
})

await test('视频校验：阿里 3 秒低于下限，建议 4', async () => {
  const issues = validateVideoArgs({ providerId: 'aliyun', model: 'wan3.0-video', duration: 3 })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].suggestion, 4)
})

await test('视频校验：阿里 10 秒合法', async () => {
  assert.deepEqual(validateVideoArgs({ providerId: 'aliyun', model: 'wan3.0-video', duration: 10 }), [])
})

await test('视频校验：Seedance 2.5-flash 不支持 1080P', async () => {
  const issues = validateVideoArgs({ providerId: 'bytedance', model: 'doubao-seedance-2-5-flash-261115', resolution: '1080P' })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].field, 'resolution')
})

await test('视频校验：Seedance 2.5 标准版支持 1080P', async () => {
  assert.deepEqual(validateVideoArgs({ providerId: 'bytedance', model: 'doubao-seedance-2-5-260628', resolution: '1080P' }), [])
})

await test('视频校验：MiniMax 1080P 建议换成 2K', async () => {
  const issues = validateVideoArgs({ providerId: 'minimax', model: 'MiniMax-H3', resolution: '1080P' })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].suggestion, '2K')
})

await test('视频校验：MiniMax 文生视频不能用 adaptive', async () => {
  const issues = validateVideoArgs({ providerId: 'minimax', model: 'MiniMax-H3', ratio: 'adaptive', hasImage: false })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].field, 'ratio')
})

await test('视频校验：MiniMax 图生视频只能 adaptive', async () => {
  const issues = validateVideoArgs({ providerId: 'minimax', model: 'MiniMax-H3', ratio: '16:9', hasImage: true })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].field, 'ratio')
})

await test('视频校验：阿里文生视频可以用 adaptive', async () => {
  assert.deepEqual(validateVideoArgs({ providerId: 'aliyun', model: 'wan3.0-video', ratio: 'adaptive', hasImage: false }), [])
})

await test('视频校验：3:1 不在公共比例列表里', async () => {
  const issues = validateVideoArgs({ providerId: 'aliyun', model: 'wan3.0-video', ratio: '3:1' })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].field, 'ratio')
})

await test('生图校验：阿里 100*100 面积太小', async () => {
  const issues = validateImageArgs({ providerId: 'aliyun', size: '100*100' })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].field, 'size')
})

await test('生图校验：MiniMax 接受 16:9 比例', async () => {
  assert.deepEqual(validateImageArgs({ providerId: 'minimax', size: '16:9' }), [])
})

await test('生图校验：阿里不接受比例写法', async () => {
  const issues = validateImageArgs({ providerId: 'aliyun', size: '16:9' })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].field, 'size')
})

await test('生图校验：张数 9 超出 1~4', async () => {
  const issues = validateImageArgs({ providerId: 'aliyun', count: 9 })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].field, 'count')
})

await test('语音校验：语速 3 超出上限，建议 2', async () => {
  const issues = validateTtsArgs({ speed: 3 })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].field, 'speed')
  assert.equal(issues[0].suggestion, 2)
})

await test('语音校验：语速 1.5 合法', async () => {
  assert.deepEqual(validateTtsArgs({ speed: 1.5 }), [])
})

await test('视频校验：清晰度大小写不敏感', async () => {
  assert.deepEqual(validateVideoArgs({ providerId: 'bytedance', model: 'doubao-seedance-2-5-260628', duration: 10, resolution: '1080p' }), [])
  assert.deepEqual(validateVideoArgs({ providerId: 'minimax', model: 'MiniMax-H3', resolution: '2k' }), [])
})

await test('视频校验：阿里 768P / 2K 建议回落到同家最接近的档位', async () => {
  assert.equal(validateVideoArgs({ providerId: 'aliyun', model: 'wan3.0-video', resolution: '768P' })[0].suggestion, '720P')
  assert.equal(validateVideoArgs({ providerId: 'aliyun', model: 'wan3.0-video', resolution: '2K' })[0].suggestion, '1080P')
})

await test('视频校验：清晰度建议必须「最接近」，不能一律掉到最低档', async () => {
  const suggest = (providerId, model, resolution) =>
    validateVideoArgs({ providerId, model, resolution }).find(issue => issue.field === 'resolution')?.suggestion
  // flash 不支持 1080P：要降到离得最近的 720P，而不是列表开头的 480P。
  assert.equal(suggest('bytedance', 'doubao-seedance-2-5-flash-261115', '1080P'), '720P')
  assert.equal(suggest('bytedance', 'doubao-seedance-2-5-flash-261115', '2K'), '720P')
  // MiniMax 只有 768P / 2K：要 1080P 应该升到最接近的 2K，而不是被拽到 768P。
  assert.equal(suggest('minimax', 'MiniMax-H3', '1080P'), '2K')
  assert.equal(suggest('minimax', 'MiniMax-H3', '480P'), '768P')
})

await test('生图校验：像素面积上限也能挡住（5000*5000 超过 2560²）', async () => {
  const issues = validateImageArgs({ providerId: 'aliyun', size: '5000*5000' })
  assert.equal(issues.length, 1)
  assert.notEqual(issues[0].suggestion, '5000*5000')
})

await test('生图校验：合法像素尺寸不报错（含 x 分隔）', async () => {
  assert.deepEqual(validateImageArgs({ providerId: 'aliyun', size: '1024*1024' }), [])
  assert.deepEqual(validateImageArgs({ providerId: 'aliyun', size: '1024x1024' }), [])
})

await test('生图校验：MiniMax 比例越界（5:1 超出 3:1）', async () => {
  const issues = validateImageArgs({ providerId: 'minimax', size: '5:1' })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].field, 'size')
})

await test('参数校验：未传参数时三家都返回空 issues', async () => {
  for (const providerId of ['aliyun', 'bytedance', 'minimax']) {
    assert.deepEqual(validateVideoArgs({ providerId, model: 'MiniMax-H3' }), [], `${providerId} video`)
    assert.deepEqual(validateImageArgs({ providerId }), [], `${providerId} image`)
  }
  assert.deepEqual(validateTtsArgs({}), [])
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
  assert.deepEqual(providers.bytedance.configured({ speechApiKey: 's' }), {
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
