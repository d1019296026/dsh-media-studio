/**
 * Media Studio —— 三家厂商的服务端适配器。
 *
 * 这一层只跑在 Host 进程里：API Key 从 credential store 按引用解析，任何密钥都不会
 * 进入浏览器、日志或返回体。浏览器只拿到「这个服务商配没配密钥」的布尔值。
 *
 * 每个适配器都实现同一组能力函数，缺哪项能力就不提供那个函数，路由层据此拒绝请求。
 */

/** 统一的调用失败：带服务商标识、HTTP 状态与原始信息，供页面展示。 */
export class ProviderError extends Error {
  constructor(provider, message, { status = 0, detail = '' } = {}) {
    super(message)
    this.name = 'ProviderError'
    this.provider = provider
    this.status = status
    this.detail = detail
  }
}

/** 远端返回体里挖一个字段，路径用点号分隔。 */
function pick(value, path) {
  let cursor = value
  for (const part of path.split('.')) {
    if (cursor === null || cursor === undefined) return undefined
    cursor = Array.isArray(cursor) ? cursor[Number(part)] : cursor[part]
  }
  return cursor
}

/** 发一个请求并把非 2xx 变成 ProviderError，同时在错误里保留服务商的原始说明。 */
async function request(provider, url, { method = 'GET', headers = {}, body, timeoutMs = 120_000 } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response
  try {
    response = await fetch(url, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new ProviderError(provider, controller.signal.aborted ? '请求超时' : `网络请求失败：${reason}`)
  } finally {
    clearTimeout(timer)
  }
  const text = await response.text()
  let parsed
  try {
    parsed = text === '' ? {} : JSON.parse(text)
  } catch {
    parsed = undefined
  }
  if (!response.ok) {
    const detail = parsed === undefined ? text.slice(0, 800) : JSON.stringify(parsed).slice(0, 800)
    throw new ProviderError(provider, `${response.status} ${response.statusText}`, {
      status: response.status,
      detail,
    })
  }
  if (parsed === undefined) {
    throw new ProviderError(provider, '上游返回的不是 JSON', { status: response.status, detail: text.slice(0, 800) })
  }
  return parsed
}

/** 把一个远端错误体翻译成尽量可读的一句话。 */
function describe(provider, payload) {
  const message =
    pick(payload, 'error.message') ??
    pick(payload, 'message') ??
    pick(payload, 'base_resp.status_msg') ??
    (typeof payload === 'string' ? payload : JSON.stringify(payload))
  return new ProviderError(provider, String(message).slice(0, 600), {
    detail: JSON.stringify(payload).slice(0, 800),
  })
}

/** 轮询直到 predicate 判定终态；超时抛错。 */
async function poll(provider, probe, { intervalMs = 3000, timeoutMs = 600_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const snapshot = await probe()
    if (snapshot.done || snapshot.failed) return snapshot
    if (Date.now() > deadline) {
      throw new ProviderError(provider, '等待生成结果超时，任务可能仍在上游运行')
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
}

// ---------------------------------------------------------------------------
// 字节 —— 方舟（生图 / 生视频）+ 豆包语音（TTS / 声音复刻）
// 两套体系：方舟用 ark.cn-beijing.volces.com 与 Bearer；语音用 openspeech.bytedance.com
// 与 X-Api-Key（新版控制台）或 X-Api-App-Id + X-Api-Access-Key（旧版控制台）。
// ---------------------------------------------------------------------------

const ARK_BASE = 'https://ark.cn-beijing.volces.com/api/v3'
const SPEECH_BASE = 'https://openspeech.bytedance.com'

/**
 * 语音侧鉴权头。
 *
 * 新版控制台只给一个 X-Api-Key；旧版给 APPID + Access Token 两个。两者不通用，
 * 所以按「用户实际填了哪一组」决定，而不是让用户在界面上选控制台类型。
 */
function speechAuth(keys) {
  if (keys.speechApiKey) {
    return {
      headers: { 'X-Api-Key': keys.speechApiKey },
      // 旧版控制台的两个字段都不发。
      legacy: false,
    }
  }
  return {
    headers: {
      'X-Api-App-Id': keys.speechAppId ?? '',
      'X-Api-Access-Key': keys.speechAccessToken ?? '',
    },
    legacy: true,
  }
}

const bytedance = {
  id: 'bytedance',
  label: '字节',
  keyIds: ['arkApiKey', 'speechApiKey', 'speechAppId', 'speechAccessToken'],
  capabilities: ['image', 'video', 'tts', 'voiceClone'],

  configured(keys) {
    const ark = Boolean(keys.arkApiKey)
    const speech = Boolean(keys.speechApiKey || (keys.speechAppId && keys.speechAccessToken))
    return { image: ark, video: ark, tts: speech, voiceClone: speech }
  },

  async image(keys, params) {
    const body = {
      model: params.model || 'doubao-seedream-4-0-260415',
      prompt: params.prompt,
      size: params.size || '2K',
      response_format: 'url',
      // 默认关水印：用户要的是素材，不是带「AI生成」角标的预览图。
      watermark: params.watermark === true,
    }
    if (params.image) body.image = params.image
    const payload = await request('bytedance', `${ARK_BASE}/images/generations`, {
      method: 'POST',
      headers: { authorization: `Bearer ${keys.arkApiKey}` },
      body,
    })
    const first = pick(payload, 'data.0')
    if (!first) throw describe('bytedance', payload)
    const url = first.url ?? (first.b64_json ? `data:image/${first.output_format ?? 'jpeg'};base64,${first.b64_json}` : undefined)
    if (!url) throw new ProviderError('bytedance', '上游没有返回图片地址')
    return { kind: 'image', url, meta: { model: payload.model ?? body.model, size: first.size } }
  },

  async videoStart(keys, params) {
    const content = [{ type: 'text', text: params.prompt }]
    if (params.image) {
      // role 区分首帧 / 尾帧 / 参考图；默认按首帧传，这是图生视频最常见的一种。
      content.push({ type: 'image_url', image_url: { url: params.image }, role: params.role || 'first_frame' })
    }
    const body = {
      model: params.model || 'doubao-seedance-1-0-pro-250528',
      content,
      resolution: params.resolution || '720p',
      duration: params.duration ?? 5,
      watermark: params.watermark === true,
    }
    if (params.ratio) body.ratio = params.ratio
    const payload = await request('bytedance', `${ARK_BASE}/contents/generations/tasks`, {
      method: 'POST',
      headers: { authorization: `Bearer ${keys.arkApiKey}` },
      body,
    })
    const id = payload.id
    if (!id) throw describe('bytedance', payload)
    return { taskId: id }
  },

  async videoPoll(keys, taskId) {
    const payload = await request('bytedance', `${ARK_BASE}/contents/generations/tasks/${encodeURIComponent(taskId)}`, {
      headers: { authorization: `Bearer ${keys.arkApiKey}` },
    })
    const status = String(payload.status ?? '')
    if (status === 'succeeded') {
      const url = pick(payload, 'content.video_url')
      if (!url) throw new ProviderError('bytedance', '任务成功但没有视频地址')
      return { done: true, failed: false, url, status, meta: { lastFrame: pick(payload, 'content.last_frame_url') } }
    }
    if (status === 'failed' || status === 'cancelled' || status === 'expired') {
      const reason = pick(payload, 'error.message') ?? status
      return { done: false, failed: true, status, error: String(reason) }
    }
    return { done: false, failed: false, status: status || 'queued' }
  },

  /**
   * 语音合成。V3 unidirectional 是 chunked 流式：每行一段 JSON，`data` 是 base64 音频
   * 片段，必须按顺序拼起来才是完整音频。这里聚合成一个 Buffer 再回给页面。
   */
  async tts(keys, params) {
    const auth = speechAuth(keys)
    // 模型通过 X-Api-Resource-Id 指定；复刻音色要用 ICL 那一族，其余用 TTS 族。
    const resourceId = params.model
      || (params.speaker?.startsWith('S_') ? 'seed-icl-2.0' : 'seed-tts-2.0')
    const url = `${SPEECH_BASE}/api/v3/tts/unidirectional`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 180_000)
    let response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-resource-id': resourceId,
          'x-api-request-id': crypto.randomUUID(),
          ...auth.headers,
        },
        body: JSON.stringify({
          user: { uid: 'dsh-media-studio' },
          req_params: {
            text: params.text,
            speaker: params.speaker,
            audio_params: { format: params.format || 'mp3', sample_rate: params.sampleRate ?? 24_000 },
          },
        }),
        signal: controller.signal,
      })
    } catch (error) {
      throw new ProviderError('bytedance', `语音请求失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      clearTimeout(timer)
    }

    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => '')
      throw new ProviderError('bytedance', `${response.status} ${response.statusText}`, { status: response.status, detail: text.slice(0, 800) })
    }

    const chunks = []
    const decoder = new TextDecoder()
    let pending = ''
    let failure
    for await (const part of response.body) {
      pending += decoder.decode(part, { stream: true })
      let newline
      while ((newline = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, newline).trim()
        pending = pending.slice(newline + 1)
        if (line === '') continue
        const frame = safeParse(line)
        if (frame === undefined) continue
        const code = Number(frame.code ?? 0)
        // 20000000 是官方文档里的正常结束帧；0 是携带音频数据的帧。
        if (code === 0 && typeof frame.data === 'string' && frame.data !== '') chunks.push(Buffer.from(frame.data, 'base64'))
        else if (code !== 0 && code !== 20000000) failure ??= frame
      }
    }
    if (failure !== undefined) throw describe('bytedance', failure)
    if (chunks.length === 0) throw new ProviderError('bytedance', '语音合成没有返回音频数据')
    return { kind: 'audio', mime: params.format === 'wav' ? 'audio/wav' : 'audio/mpeg', base64: Buffer.concat(chunks).toString('base64') }
  },

  /**
   * 声音复刻。音频以 base64 内联在 JSON 里，不走 multipart。
   *
   * 后付费自定义音色的 speaker_id 必须固定写 `custom_speaker_id`，真正的名字放
   * custom_speaker_id 字段；预付费音色则是控制台下发的 `S_` 开头字符串。
   */
  async voiceStart(keys, params) {
    const auth = speechAuth(keys)
    // 预付费音色槽位由控制台下发的 S_ 前缀 id 指定；后付费自定义音色则固定把
    // speaker_id 写成 custom_speaker_id，真正的名字放 custom_speaker_id 字段。
    const slot = typeof params.speakerId === 'string' ? params.speakerId.trim() : ''
    const prepaid = slot !== '' && slot !== 'custom_speaker_id'
    const body = {
      speaker_id: prepaid ? slot : 'custom_speaker_id',
      audio: { data: params.audioBase64, format: params.format || 'wav' },
      language: params.language ?? 0,
    }
    if (!prepaid) body.custom_speaker_id = params.customSpeakerId
    if (params.text) body.text = params.text
    if (params.demoText) body.extra_params = { demo_text: params.demoText }
    const payload = await request('bytedance', `${SPEECH_BASE}/api/v3/tts/voice_clone`, {
      method: 'POST',
      headers: { 'x-api-request-id': crypto.randomUUID(), ...auth.headers },
      body,
    })
    if (payload.status === undefined) throw describe('bytedance', payload)
    return { taskId: payload.speaker_id ?? body.speaker_id, status: voiceStatusName(payload.status) }
  },

  async voicePoll(keys, speakerId) {
    const auth = speechAuth(keys)
    const payload = await request('bytedance', `${SPEECH_BASE}/api/v3/tts/get_voice`, {
      method: 'POST',
      headers: { 'x-api-request-id': crypto.randomUUID(), ...auth.headers },
      body: { speaker_id: speakerId },
    })
    const status = voiceStatusName(payload.status)
    // 2 = Success，4 = Active：都能直接拿去合成，不必等「激活」这一步。
    if (payload.status === 2 || payload.status === 4) {
      return {
        done: true,
        failed: false,
        status,
        meta: { demoAudio: pick(payload, 'speaker_status.0.demo_audio') },
      }
    }
    if (payload.status === 3) return { done: false, failed: true, status, error: '声音复刻训练失败' }
    return { done: false, failed: false, status }
  },
}

function safeParse(text) {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** 复刻训练的 status 是整数，翻译成人能读的字符串。 */
function voiceStatusName(code) {
  switch (Number(code)) {
    case 0: return 'not_found'
    case 1: return 'training'
    case 2: return 'success'
    case 3: return 'failed'
    case 4: return 'active'
    default: return 'unknown'
  }
}

// ---------------------------------------------------------------------------
// 阿里 —— 百炼 DashScope
// ---------------------------------------------------------------------------

const DASHSCOPE_BASE = 'https://dashscope.aliyuncs.com'

const aliyun = {
  id: 'aliyun',
  label: '阿里',
  keyIds: ['dashscopeApiKey'],
  capabilities: ['image', 'video', 'tts', 'voiceClone'],

  configured(keys) {
    const on = Boolean(keys.dashscopeApiKey)
    return { image: on, video: on, tts: on, voiceClone: on }
  },

  /** 百炼的鉴权头在所有接口上一致，异步任务额外带一个 X-DashScope-Async。 */
  _headers(keys, async = false) {
    return {
      authorization: `Bearer ${keys.dashscopeApiKey}`,
      ...(async ? { 'x-dashscope-async': 'enable' } : {}),
    }
  },

  /** 异步任务统一走 /api/v1/tasks/{id} 轮询。 */
  async _pollTask(keys, taskId) {
    const payload = await request('aliyun', `${DASHSCOPE_BASE}/api/v1/tasks/${encodeURIComponent(taskId)}`, {
      headers: this._headers(keys),
    })
    const status = String(pick(payload, 'output.task_status') ?? '')
    if (status === 'SUCCEEDED') return { done: true, failed: false, status, output: pick(payload, 'output') }
    if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') {
      return { done: false, failed: true, status, error: String(pick(payload, 'output.message') ?? status) }
    }
    return { done: false, failed: false, status: status || 'PENDING' }
  },

  async image(keys, params) {
    // wan2.5 及更早的模型只有异步接口：建任务（带 X-DashScope-Async）+ 轮询
    // /api/v1/tasks/{id}。wan2.6 / qwen-image 另有同步路径，但异步这条对所有
    // 图生模型都成立，一条路走到底比按模型分流更不容易错。
    const body = {
      model: params.model || 'wan2.5-t2i-preview',
      input: { prompt: params.prompt, ...(params.image ? { ref_img: params.image } : {}) },
      parameters: {
        // 百炼的尺寸分隔符是星号，不是字母 x。
        size: params.size || '1280*1280',
        n: params.n ?? 1,
        prompt_extend: true,
        watermark: params.watermark === true,
      },
    }
    const created = await request('aliyun', `${DASHSCOPE_BASE}/api/v1/services/aigc/text2image/image-synthesis`, {
      method: 'POST',
      headers: this._headers(keys, true),
      body,
    })
    const taskId = pick(created, 'output.task_id')
    if (!taskId) throw describe('aliyun', created)
    const snapshot = await poll('aliyun', () => this._pollTask(keys, taskId), { intervalMs: 5000 })
    const results = pick(snapshot.output, 'results') ?? []
    const url = pick(results, '0.url')
    if (!url) throw new ProviderError('aliyun', '任务成功但没有图片地址')
    const extraUrls = results.slice(1).map(row => row?.url).filter(value => typeof value === 'string')
    return { kind: 'image', url, extraUrls, meta: { model: body.model } }
  },

  async videoStart(keys, params) {
    // 视频只有异步路径，缺 X-DashScope-Async 会被直接拒（synchronous calls 不支持）。
    // wan2.7 / wan3.0 用 resolution + ratio，wan2.6 及更早用 size=宽*高，这里按新参数送。
    const body = {
      model: params.model || 'wan2.7-t2v',
      input: {
        prompt: params.prompt,
        ...(params.image ? { img_url: params.image } : {}),
      },
      parameters: {
        resolution: params.resolution || '720P',
        ratio: params.ratio || '16:9',
        duration: params.duration ?? 5,
        prompt_extend: true,
        watermark: params.watermark === true,
      },
    }
    const created = await request('aliyun', `${DASHSCOPE_BASE}/api/v1/services/aigc/video-generation/video-synthesis`, {
      method: 'POST',
      headers: this._headers(keys, true),
      body,
    })
    const taskId = pick(created, 'output.task_id')
    if (!taskId) throw describe('aliyun', created)
    return { taskId }
  },

  async videoPoll(keys, taskId) {
    const snapshot = await this._pollTask(keys, taskId)
    if (snapshot.done) {
      const url = pick(snapshot.output, 'video_url')
      if (!url) throw new ProviderError('aliyun', '任务成功但没有视频地址')
      return { done: true, failed: false, url, status: snapshot.status }
    }
    return snapshot
  },

  async tts(keys, params) {
    // CosyVoice / Qwen-Audio-TTS 都走 SpeechSynthesizer，同步返回 24h 有效的音频地址；
    // qwen3-tts-flash 那套走 multimodal-generation，与这里不同，用模型名前缀分流。
    const isQwen3Tts = (params.model ?? '').startsWith('qwen3-tts')
    const endpoint = isQwen3Tts
      ? `${DASHSCOPE_BASE}/api/v1/services/aigc/multimodal-generation/generation`
      : `${DASHSCOPE_BASE}/api/v1/services/audio/tts/SpeechSynthesizer`
    const body = isQwen3Tts
      ? { model: params.model, input: { text: params.text, voice: params.speaker || 'Cherry' } }
      : {
        model: params.model || 'cosyvoice-v3-flash',
        input: {
          text: params.text,
          voice: params.speaker || 'longanyang',
          format: params.format || 'mp3',
          sample_rate: params.sampleRate ?? 24_000,
          rate: params.speed ?? 1,
          volume: Math.round((params.volume ?? 1) * 50),
        },
      }
    const payload = await request('aliyun', endpoint, {
      method: 'POST',
      headers: this._headers(keys),
      body,
    })
    const url = pick(payload, 'output.audio.url')
    if (!url) throw describe('aliyun', payload)
    // 上游地址 24 小时失效；这里立刻取回来转给页面，让下载与播放都不依赖它。
    const audio = await fetch(url)
    if (!audio.ok) throw new ProviderError('aliyun', `音频下载失败：${audio.status}`)
    const format = params.format || (isQwen3Tts ? 'wav' : 'mp3')
    return {
      kind: 'audio',
      mime: format === 'wav' ? 'audio/wav' : format === 'pcm' ? 'audio/L16' : 'audio/mpeg',
      base64: Buffer.from(await audio.arrayBuffer()).toString('base64'),
    }
  },

  /**
   * 声音复刻是同步的：一次调用直接拿 voice_id，没有 task_id 可轮询。
   *
   * 两族模型的返回字段不同（CosyVoice 族给 voice_id，Qwen-Omni 族给 voice），
   * action 也不同（create_voice vs create），这里按 target_model 分流。
   */
  async voiceStart(keys, params) {
    const targetModel = params.targetModel || 'cosyvoice-v3-plus'
    const isOmni = targetModel.startsWith('qwen') && targetModel.includes('omni')
    const audio = params.audioUrl || (params.audioBase64 ? `data:${params.mime || 'audio/wav'};base64,${params.audioBase64}` : '')
    if (audio === '') throw new ProviderError('aliyun', '声音复刻需要一段公网可访问的音频地址或上传的音频文件')

    const body = isOmni
      ? {
        model: 'qwen-voice-enrollment',
        input: {
          action: 'create',
          target_model: targetModel,
          preferred_name: params.customSpeakerId || 'dshvoice',
          audio: { data: audio },
        },
        parameters: { voice_clone_mode: 'normal' },
      }
      : {
        model: 'voice-enrollment',
        input: {
          action: 'create_voice',
          target_model: targetModel,
          // prefix 最多 10 位字母数字，最终音色名是 {target_model}-{prefix}-{唯一串}。
          prefix: (params.customSpeakerId || 'dshvoice').replace(/[^A-Za-z0-9]/g, '').slice(0, 10) || 'dshvoice',
          audio,
          language_hints: ['zh'],
        },
      }

    const payload = await request('aliyun', `${DASHSCOPE_BASE}/api/v1/services/audio/tts/customization`, {
      method: 'POST',
      headers: this._headers(keys),
      body,
    })
    const voiceId = pick(payload, 'output.voice_id') ?? pick(payload, 'output.voice')
    if (!voiceId) throw describe('aliyun', payload)
    return { taskId: voiceId, status: 'success', done: true }
  },

  async voicePoll(_keys, voiceId) {
    // 百炼的声音复刻是同步返回 voice_id 的，创建即完成。
    return { done: true, failed: false, status: 'success', meta: { voiceId } }
  },
}

// ---------------------------------------------------------------------------
// MiniMax
// ---------------------------------------------------------------------------

const MINIMAX_BASE = 'https://api.minimax.cn'

const minimax = {
  id: 'minimax',
  label: 'MiniMax',
  keyIds: ['minimaxApiKey'],
  capabilities: ['image', 'video', 'tts', 'voiceClone'],

  configured(keys) {
    const on = Boolean(keys.minimaxApiKey)
    return { image: on, video: on, tts: on, voiceClone: on }
  },

  _headers(keys) {
    return { authorization: `Bearer ${keys.minimaxApiKey}` }
  },

  /** MiniMax 的成败很多时候藏在 base_resp 里而不是 HTTP 状态码，必须单独判。 */
  _check(payload) {
    const code = pick(payload, 'base_resp.status_code')
    if (code !== undefined && code !== 0) {
      throw new ProviderError('minimax', String(pick(payload, 'base_resp.status_msg') ?? `错误码 ${code}`), {
        detail: JSON.stringify(payload).slice(0, 800),
      })
    }
    return payload
  },

  async image(keys, params) {
    const model = params.model || 'image-01'
    const payload = this._check(await request('minimax', `${MINIMAX_BASE}/v1/image_generation`, {
      method: 'POST',
      headers: this._headers(keys),
      body: {
        model,
        prompt: params.prompt,
        aspect_ratio: params.aspectRatio || '1:1',
        response_format: 'url',
        n: params.n ?? 1,
        prompt_optimizer: true,
        aigc_watermark: params.watermark === true,
      },
    }))
    const urls = pick(payload, 'data.image_urls') ?? []
    if (urls.length === 0) throw new ProviderError('minimax', '上游没有返回图片地址', { detail: JSON.stringify(payload).slice(0, 800) })
    return { kind: 'image', url: urls[0], extraUrls: urls.slice(1), meta: { model } }
  },

  async videoStart(keys, params) {
    const body = {
      model: params.model || 'MiniMax-Hailuo-2.3',
      prompt: params.prompt,
      duration: params.duration ?? 6,
      resolution: params.resolution || '1080P',
      prompt_optimizer: true,
    }
    // 图生视频走 first_frame_image，接受公网 URL 或 data URL。
    if (params.image) body.first_frame_image = params.image
    const payload = this._check(await request('minimax', `${MINIMAX_BASE}/v1/video_generation`, {
      method: 'POST',
      headers: this._headers(keys),
      body,
    }))
    const taskId = payload.task_id
    if (!taskId) throw new ProviderError('minimax', '上游没有返回任务 ID', { detail: JSON.stringify(payload).slice(0, 800) })
    return { taskId }
  },

  async videoPoll(keys, taskId) {
    const payload = this._check(await request('minimax', `${MINIMAX_BASE}/v1/query/video_generation?task_id=${encodeURIComponent(taskId)}`, {
      headers: this._headers(keys),
    }))
    const status = String(payload.status ?? '')
    if (status === 'Success') {
      const fileId = payload.file_id
      if (!fileId) throw new ProviderError('minimax', '任务成功但没有 file_id')
      // v1 的 file_id 本身不是地址，必须再换一次下载链接（有效期 1 小时）。
      const file = this._check(await request('minimax', `${MINIMAX_BASE}/v1/files/retrieve?file_id=${encodeURIComponent(String(fileId))}`, {
        headers: this._headers(keys),
      }))
      const url = pick(file, 'file.download_url')
      if (!url) throw new ProviderError('minimax', '换不到视频下载地址', { detail: JSON.stringify(file).slice(0, 800) })
      return { done: true, failed: false, url, status }
    }
    if (status === 'Fail') {
      return { done: false, failed: true, status, error: String(payload.error_message ?? '生成失败') }
    }
    return { done: false, failed: false, status: status || 'Queueing' }
  },

  /**
   * T2A v2 默认返回 hex 编码的音频（不是 base64、也不是 URL），
   * 只有显式要 url 且非流式时才有地址。这里按 hex 收，最稳。
   */
  async tts(keys, params) {
    const format = params.format || 'mp3'
    const payload = this._check(await request('minimax', `${MINIMAX_BASE}/v1/t2a_v2`, {
      method: 'POST',
      headers: this._headers(keys),
      body: {
        model: params.model || 'speech-2.6-turbo',
        text: params.text,
        stream: false,
        voice_setting: {
          voice_id: params.speaker || 'male-qn-qingse',
          speed: params.speed ?? 1,
          vol: params.volume ?? 1,
          pitch: 0,
        },
        audio_setting: { sample_rate: params.sampleRate ?? 32_000, bitrate: 128_000, format, channel: 1 },
        output_format: 'hex',
      },
    }))
    const hex = pick(payload, 'data.audio')
    if (typeof hex !== 'string' || hex === '') {
      throw new ProviderError('minimax', '上游没有返回音频数据', { detail: JSON.stringify(payload).slice(0, 800) })
    }
    return {
      kind: 'audio',
      mime: format === 'wav' ? 'audio/wav' : format === 'pcm' ? 'audio/L16' : 'audio/mpeg',
      base64: Buffer.from(hex, 'hex').toString('base64'),
    }
  },

  /**
   * 复刻两步：先 multipart 上传拿 file_id（int64），再 voice_clone 绑定自定义 voice_id。
   * 音色 7 天内没被任何 TTS 用过会被上游删除。
   */
  async voiceStart(keys, params) {
    const form = new FormData()
    form.append('purpose', 'voice_clone')
    form.append(
      'file',
      new Blob([Buffer.from(params.audioBase64, 'base64')], { type: params.mime || 'audio/wav' }),
      params.fileName || 'sample.wav',
    )
    const uploaded = await fetch(`${MINIMAX_BASE}/v1/files/upload`, {
      method: 'POST',
      headers: this._headers(keys),
      body: form,
    })
    const uploadPayload = await uploaded.json().catch(() => ({}))
    if (!uploaded.ok) throw describe('minimax', uploadPayload)
    this._check(uploadPayload)
    const fileId = pick(uploadPayload, 'file.file_id')
    if (fileId === undefined) throw new ProviderError('minimax', '上传音频失败', { detail: JSON.stringify(uploadPayload).slice(0, 800) })

    // file_id 在上游是 int64，按数字传；voice_id 传了 text 就必须带上 model 才能出试听。
    const body = { file_id: fileId, voice_id: params.voiceId }
    if (params.demoText) {
      body.text = params.demoText
      body.model = params.model || 'speech-2.6-turbo'
    }
    const cloned = this._check(await request('minimax', `${MINIMAX_BASE}/v1/voice_clone`, {
      method: 'POST',
      headers: this._headers(keys),
      body,
    }))
    return { taskId: params.voiceId, status: 'success', done: true, meta: { demoAudio: cloned.demo_audio } }
  },

  async voicePoll(_keys, voiceId) {
    return { done: true, failed: false, status: 'success', meta: { voiceId } }
  },
}

// ---------------------------------------------------------------------------

export const providers = { bytedance, aliyun, minimax }

/** 每个能力对应哪几个服务商实现了它 —— 页面据此渲染下拉与空状态。 */
export function capabilityMatrix() {
  const matrix = { image: [], video: [], tts: [], voiceClone: [] }
  for (const provider of Object.values(providers)) {
    for (const capability of provider.capabilities) matrix[capability].push(provider.id)
  }
  return matrix
}

// ---------------------------------------------------------------------------
// 模型目录
//
// 生成前必须让用户选一个模型，所以「有哪些可选」得是一份明确的数据，而不是散在
// 各适配器里的 `|| 默认值`。这份目录同时被三处消费：
//   - Agent 工具的 model 参数（枚举），让模型名在 schema 里可见；
//   - 工具的「询问用户」流程，据此列出带人话说明的候选；
//   - 设置页的能力概览。
//
// 名字都取官方 Model ID；label 是给人看的中文名，note 说明它适合什么。
// ---------------------------------------------------------------------------

export const MODEL_CATALOG = {
  aliyun: {
    image: [
      { id: 'wan2.5-t2i-preview', label: '万相 2.5 文生图', note: '默认，通用写实与插画' },
      { id: 'wan2.2-t2i-plus', label: '万相 2.2 增强', note: '画质更好，速度略慢' },
      { id: 'wanx2.1-t2i-turbo', label: '万相 2.1 极速', note: '最快最便宜，适合草稿' },
      { id: 'qwen-image-3.0-pro', label: '通义千问图像 Pro', note: '擅长中文语义与图中文字' },
    ],
    video: [
      { id: 'wan2.7-t2v', label: '万相 2.7 文生视频', note: '默认，支持 ratio + resolution' },
      { id: 'wan2.6-i2v-flash', label: '万相 2.6 图生视频', note: '图生视频，速度快' },
      { id: 'wan2.5-i2v-preview', label: '万相 2.5 图生视频', note: '兼容更早的参数格式' },
    ],
    tts: [
      { id: 'cosyvoice-v3-flash', label: 'CosyVoice v3 Flash', note: '默认，快且便宜' },
      { id: 'cosyvoice-v3-plus', label: 'CosyVoice v3 Plus', note: '音质更好，适合成品' },
      { id: 'qwen3-tts-flash', label: 'Qwen3 TTS Flash', note: '通义千问音色，响应快' },
    ],
    voiceClone: [
      { id: 'cosyvoice-v3-plus', label: 'CosyVoice v3 Plus', note: '默认，复刻质量最好' },
      { id: 'cosyvoice-v3-flash', label: 'CosyVoice v3 Flash', note: '复刻快，音质略逊' },
      { id: 'qwen3.8-omni-flash-realtime', label: 'Qwen Omni 实时', note: '通义 Omni 音色族，字段不同已适配' },
    ],
  },
  bytedance: {
    image: [
      { id: 'doubao-seedream-4-0-260415', label: 'Seedream 4.0', note: '默认，画质均衡' },
      { id: 'doubao-seedream-5-5-261028', label: 'Seedream 5.5', note: '最新最强，单价更高' },
      { id: 'doubao-seedream-5-0-flash-260915', label: 'Seedream 5.0 Flash', note: '便宜快速' },
    ],
    video: [
      { id: 'doubao-seedance-1-0-pro-250528', label: 'Seedance 1.0 Pro', note: '默认，支持首尾帧' },
      { id: 'doubao-seedance-2-5-260628', label: 'Seedance 2.5', note: '新代，支持生成音频' },
      { id: 'doubao-seedance-2-5-flash-261115', label: 'Seedance 2.5 Flash', note: '快且省' },
    ],
    tts: [
      { id: 'seed-tts-2.0', label: '豆包 TTS 2.0', note: '默认，音质最好' },
      { id: 'seed-tts-1.0', label: '豆包 TTS 1.0', note: '兼容旧音色' },
      { id: 'seed-tts-1.0-concurr', label: '豆包 TTS 1.0 并发版', note: '高并发场景' },
    ],
    voiceClone: [
      { id: 'seed-icl-2.0', label: '声音复刻 2.0', note: '默认，效果最好' },
      { id: 'seed-icl-1.0', label: '声音复刻 1.0', note: '兼容旧音色槽位' },
    ],
  },
  minimax: {
    image: [
      { id: 'image-01', label: 'image-01', note: '默认，支持 1:1 到 21:9' },
      { id: 'image-01-live', label: 'image-01 Live', note: '带画风预设' },
    ],
    video: [
      { id: 'MiniMax-Hailuo-2.3', label: 'Hailuo 2.3', note: '默认，1080P 6 秒' },
      { id: 'MiniMax-Hailuo-02', label: 'Hailuo 02', note: '支持 10 秒 / 768P' },
      { id: 'I2V-01-Director', label: 'I2V Director', note: '图生视频，镜头语言更好' },
    ],
    tts: [
      { id: 'speech-2.6-turbo', label: 'speech 2.6 Turbo', note: '默认，性价比高' },
      { id: 'speech-2.8-hd', label: 'speech 2.8 HD', note: '最新，支持语气词标签' },
      { id: 'speech-02-hd', label: 'speech 02 HD', note: '稳定旧版' },
    ],
    voiceClone: [
      { id: 'speech-2.6-turbo', label: 'speech 2.6 Turbo', note: '默认' },
      { id: 'speech-2.8-hd', label: 'speech 2.8 HD', note: '试听质量更好' },
    ],
  },
}

/** 每个能力各自的默认模型（目录里第一条，或专门标注的那条）。 */
export function defaultModel(providerId, capability) {
  const list = MODEL_CATALOG[providerId]?.[capability] ?? []
  const preferred = list.find(entry => entry.note?.startsWith('默认'))
  return (preferred ?? list[0])?.id ?? ''
}

/**
 * 某服务商在某能力下可选的模型。
 *
 * 返回带 provider 归属的扁平列表，供工具把候选一次性说清楚。
 */
export function modelsFor(providerId, capability) {
  return (MODEL_CATALOG[providerId]?.[capability] ?? []).map(entry => ({ ...entry, provider: providerId }))
}

/** 跨服务商汇总某个能力的全部候选（带 provider 标注）。 */
export function allModels(capability) {
  return Object.keys(MODEL_CATALOG).flatMap(providerId => modelsFor(providerId, capability))
}

/** 按 id 反查某个模型属于哪个服务商，用于用户只给了模型名的情况。 */
export function providerOfModel(modelId) {
  for (const [providerId, byCapability] of Object.entries(MODEL_CATALOG)) {
    for (const list of Object.values(byCapability)) {
      if (list.some(entry => entry.id === modelId)) return providerId
    }
  }
  return undefined
}

export { poll }
