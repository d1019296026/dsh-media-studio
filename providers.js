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
// 两套体系：方舟用 ark.cn-beijing.volces.com 与 Bearer；语音用 X-Api-Key。
// ---------------------------------------------------------------------------

const ARK_BASE = 'https://ark.cn-beijing.volces.com/api/v3'
const SPEECH_BASE = 'https://openspeech.bytedance.com'
/**
 * 豆包语音合成模型 3.0 的域名。3.0 与 2.0 是两套互不相通的协议：
 * 3.0 换了域名、路径（音色进 URL）、鉴权（只认 X-Api-Key）和请求体（model_id 放 body）。
 * 用 2.0 的接口打 3.0 音色，上游会直接 403，而且不带任何错误体，极像"没权限"。
 */
const SPEECH_V3_BASE = 'https://voice.cn-beijing.volces.com'

/**
 * 语音侧鉴权头。
 *
 * 只支持新版控制台的单个 API Key。旧版控制台的 APPID + Access Token 组合已经移除：
 * 当前目录里唯一的语音模型是 seed-tts-3.0，它走的新协议只认 X-Api-Key，
 * 旧版凭证配上去只会每次都 401，而设置页却显示「已配置」，比直接不支持更难排查。
 */
function speechHeaders(keys) {
  return { 'X-Api-Key': keys.speechApiKey }
}

const bytedance = {
  id: 'bytedance',
  label: '字节',
  keyIds: ['arkApiKey', 'speechApiKey'],
  capabilities: ['image', 'video', 'tts', 'voiceClone'],

  configured(keys) {
    const ark = Boolean(keys.arkApiKey)
    const speech = Boolean(keys.speechApiKey)
    return { image: ark, video: ark, tts: speech, voiceClone: speech }
  },

  async image(keys, params) {
    const body = {
      model: params.model || 'doubao-seedream-5-5-261028',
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
      model: params.model || 'doubao-seedance-2-5-260628',
      content,
      resolution: (params.resolution || '720p').toLowerCase(),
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
   * 语音合成入口：按模型族分流。
   *
   * - seed-tts-3.0：走 3.0 新协议（voice.cn-beijing.volces.com，音色在 URL 里，model_id 在 body）。
   * - 其余（seed-tts-2.0 / 1.0、S_ 开头的复刻音色）：走 2.0 时代的 unidirectional 协议。
   */
  async tts(keys, params) {
    const model = params.model ?? ''
    const speaker = params.speaker ?? ''
    if (model.startsWith('seed-tts-3') && !speaker.startsWith('S_')) {
      return this._ttsV3(keys, params)
    }
    return this._ttsLegacy(keys, params)
  },

  /**
   * 豆包语音合成 3.0：POST /api/v3/text-to-speech/{voice_id}/streaming
   *
   * 鉴权只认 X-Api-Key（新版控制台）。响应是 JSONL：ready → audio* → final；
   * 每个 audio 事件的 audio 字段是一段 base64，按顺序拼起来才是完整音频。
   * 一个 HTTP chunk 可能含半行或多行，所以必须按换行符切、跨 chunk 拼半行。
   */
  async _ttsV3(keys, params) {
    const voiceId = encodeURIComponent(params.speaker ?? '')
    const url = `${SPEECH_V3_BASE}/api/v3/text-to-speech/${voiceId}/streaming`
    const format = params.format || 'mp3'
    // 目录里用的是插件内部 ID（seed-tts-3.0），上游 3.0 协议要的是 model_id（doubao-seed-tts-3.0）。
    const modelId = params.model
      ? (params.model.startsWith('doubao-') ? params.model : `doubao-${params.model}`)
      : 'doubao-seed-tts-3.0'
    const body = {
      text: params.text,
      model_id: modelId,
      output_format: { format, sample_rate: params.sampleRate ?? 24_000 },
    }
    if (params.speed !== undefined && params.speed !== 1) body.voice_settings = { speed: params.speed }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 180_000)
    let response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': keys.speechApiKey,
          'x-request-id': crypto.randomUUID(),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (error) {
      throw new ProviderError('bytedance', `语音请求失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      clearTimeout(timer)
    }

    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => '')
      // 3.0 的错误体是 { event: "error", error: { code, message } }，把它翻成可读的一句话。
      let code = ''
      let message = ''
      try {
        const parsed = JSON.parse(text.split('\n')[0])
        code = String(parsed.error?.code ?? '')
        message = String(parsed.error?.message ?? '')
      } catch { /* 非 JSON，退回状态码 */ }
      const hint = response.status === 403
        ? '。鉴权被拒：请确认 SPEECH_API_KEY 来自豆包语音控制台（新版），且已开通语音合成模型 3.0'
        : response.status === 401
          ? '。API Key 无效：请到豆包语音控制台重新获取'
          : ''
      throw new ProviderError('bytedance', `${response.status} ${response.statusText}${code ? ` [${code}]` : ''}${message ? ` ${message}` : ''}${hint}`, {
        status: response.status,
        detail: text.slice(0, 800),
      })
    }

    const chunks = []
    const decoder = new TextDecoder()
    let pending = ''
    for await (const part of response.body) {
      pending += decoder.decode(part, { stream: true })
      let newline
      while ((newline = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, newline).trim()
        pending = pending.slice(newline + 1)
        if (line === '') continue
        const frame = safeParse(line)
        if (frame === undefined) continue
        if (frame.event === 'audio' && typeof frame.audio === 'string' && frame.audio !== '') {
          chunks.push(Buffer.from(frame.audio, 'base64'))
        } else if (frame.event === 'error') {
          throw describe('bytedance', frame)
        }
      }
    }
    if (chunks.length === 0) throw new ProviderError('bytedance', '语音合成没有返回音频数据')
    return {
      kind: 'audio',
      mime: format === 'wav' ? 'audio/wav' : format === 'pcm' ? 'audio/L16' : 'audio/mpeg',
      base64: Buffer.concat(chunks).toString('base64'),
    }
  },

  /**
   * 豆包语音 2.0 / 1.0 与复刻音色：V3 unidirectional，chunked 流式。
   * 每行一段 JSON，`data` 是 base64 音频片段，必须按顺序拼起来才是完整音频。
   * 这里聚合成一个 Buffer 再回给页面。
   */
  async _ttsLegacy(keys, params) {
    // 模型通过 X-Api-Resource-Id 指定。复刻音色（S_ 前缀）必须用 ICL 族，这个判断要优先于
    // params.model：否则 model=seed-tts-3.0 会把复刻音色错送到 TTS 族，上游直接拒掉。
    // 注意：这个头没有 seed-tts-3.0 取值，3.0 走的是 _ttsV3，根本不会到这里。
    const resourceId = params.speaker?.startsWith('S_')
      ? 'seed-icl-2.0'
      : (params.model || 'seed-tts-2.0')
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
          ...speechHeaders(keys),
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
      headers: { 'x-api-request-id': crypto.randomUUID(), ...speechHeaders(keys) },
      body,
    })
    if (payload.status === undefined) throw describe('bytedance', payload)
    return { taskId: payload.speaker_id ?? body.speaker_id, status: voiceStatusName(payload.status) }
  },

  async voicePoll(keys, speakerId) {
    const payload = await request('bytedance', `${SPEECH_BASE}/api/v3/tts/get_voice`, {
      method: 'POST',
      headers: { 'x-api-request-id': crypto.randomUUID(), ...speechHeaders(keys) },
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

/**
 * 千问图像的尺寸归一化。
 *
 * 上层可能传来「1K」「2K」这种档位，或「1280*960」「1024x1024」这种具体尺寸。
 * 接口只认「宽*高」星号格式，面积须在 512²~2560² 之间，所以这里统一成具体像素。
 * 档位默认取正方形；具体尺寸只做分隔符归一与面积夹取，不猜用户的宽高比意图。
 */
function normalizeQwenImageSize(size) {
  const MIN_AREA = 512 * 512
  const MAX_AREA = 2560 * 2560
  const tier = String(size ?? '').trim().toUpperCase()
  if (tier === '1K') return '1024*1024'
  if (tier === '2K') return '2048*2048'
  if (tier === '') return '1024*1024'
  const match = /^(\d{2,5})\s*[*xX×]\s*(\d{2,5})$/.exec(tier)
  if (match === null) return '1024*1024'
  let width = Number(match[1])
  let height = Number(match[2])
  const area = width * height
  if (area < MIN_AREA || area > MAX_AREA) {
    const scale = Math.sqrt((area < MIN_AREA ? MIN_AREA : MAX_AREA) / area)
    width = Math.round(width * scale)
    height = Math.round(height * scale)
  }
  return `${width}*${height}`
}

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
    // 千问图像走 DashScope 原生同步接口 multimodal-generation：size 用星号「宽*高」，
    // 图生图时把 image 放在 content 里、text 之前。响应在 output.choices[0].message.content[].image。
    const content = []
    if (params.image) content.push({ image: params.image })
    content.push({ text: params.prompt })
    const body = {
      model: params.model || 'qwen-image-3.0-pro',
      input: { messages: [{ role: 'user', content }] },
      parameters: {
        size: normalizeQwenImageSize(params.size),
        n: params.n ?? 1,
        prompt_extend: true,
        watermark: params.watermark === true,
      },
    }
    const payload = await request('aliyun', `${DASHSCOPE_BASE}/api/v1/services/aigc/multimodal-generation/generation`, {
      method: 'POST',
      headers: this._headers(keys),
      body,
    })
    const content0 = pick(payload, 'output.choices.0.message.content') ?? []
    const urls = content0.map(item => item?.image).filter(value => typeof value === 'string' && value !== '')
    if (urls.length === 0) throw new ProviderError('aliyun', '上游没有返回图片地址')
    return { kind: 'image', url: urls[0], extraUrls: urls.slice(1), meta: { model: body.model, size: body.parameters.size } }
  },

  async videoStart(keys, params) {
    // wan3.0 系列只有异步路径：建任务 + 轮询 /api/v1/tasks/{id}，缺 X-DashScope-Async 会被拒。
    const body = {
      model: params.model || 'wan3.0-video',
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
          voice: params.speaker || 'longqiang_v3',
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
    const targetModel = params.targetModel || 'cosyvoice-v3.5-plus'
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

  /** 列出账号下的 CosyVoice 音色（复刻 + 设计）。只读、免费。按 target_model 过滤到能用于指定模型的那些。 */
  async listVoices(keys, targetModel) {
    const payload = await request('aliyun', `${DASHSCOPE_BASE}/api/v1/services/audio/tts/customization`, {
      method: 'POST',
      headers: this._headers(keys),
      body: { model: 'voice-enrollment', input: { action: 'list_voice', page_size: 100, page_index: 0 } },
    })
    const list = pick(payload, 'output.voice_list') ?? []
    return list
      .filter(row => typeof row?.voice_id === 'string' && row.voice_id !== '')
      .filter(row => targetModel === undefined || targetModel === '' || row.target_model === targetModel)
      .map(row => ({
        id: row.voice_id,
        targetModel: row.target_model ?? '',
        status: row.status ?? '',
        createdAt: row.gmt_create ?? '',
      }))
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

  /**
   * MiniMax 的成败很多时候藏在响应体里而不是 HTTP 状态码，必须单独判。
   *
   * 两代接口的错误形状不同：
   *   - v1（t2a / voice_clone）：`base_resp.status_code` 非 0；
   *   - v2（视频）与 images：OpenAI 风格，`type: "error"` + `error.{code,message}`，HTTP 状态码才是真实错误码。
   */
  _check(payload) {
    const code = pick(payload, 'base_resp.status_code')
    if (code !== undefined && code !== 0) {
      throw new ProviderError('minimax', String(pick(payload, 'base_resp.status_msg') ?? `错误码 ${code}`), {
        detail: JSON.stringify(payload).slice(0, 800),
      })
    }
    const oai = pick(payload, 'error.message')
    if (typeof oai === 'string' && oai !== '') {
      const oaiCode = pick(payload, 'error.type') ?? pick(payload, 'error.code')
      throw new ProviderError('minimax', `${oaiCode ? `[${oaiCode}] ` : ''}${oai}`, {
        detail: JSON.stringify(payload).slice(0, 800),
      })
    }
    return payload
  },

  /**
   * MiniMax-H3-Image 文生图 / 图片编辑。
   *
   * 走 /v1/images/generations（同步）。尺寸有两种二选一的写法：
   *   - size = "宽x高"：直接指定像素，此时绝不能再传 aspect_ratio / area（会 400）；
   *   - size 省略或 auto：按 aspect_ratio（默认 auto）+ area（1K/2K/4K，默认 4K）算。
   * 只要有一张成功就返回 200，所以必须逐项看 data[].error，不能只看 HTTP 状态码。
   */
  async image(keys, params) {
    const model = params.model || 'MiniMax-H3-Image'
    const body = {
      model,
      prompt: params.prompt,
      n: params.n ?? 1,
      response_format: 'url',
      output_format: 'png',
    }
    // 上层传的是「宽*高」这种具体尺寸：H3-Image 要字母 x，且此时不能带 aspect_ratio / area。
    const explicitSize = typeof params.size === 'string' && /^\d{2,5}\s*[*xX×]\s*\d{2,5}$/.test(params.size.trim())
      ? params.size.trim().replace(/[*×]/g, 'x').replace(/[xX]/, 'x')
      : undefined
    if (explicitSize !== undefined) {
      body.size = explicitSize
    } else {
      body.aspect_ratio = params.aspectRatio || 'auto'
      // area 是面积档位（1K / 2K / 4K）；上游把它当字符串枚举传，传别的会 400。
      const area = String(params.area ?? '4K').toUpperCase()
      if (['1K', '2K', '4K'].includes(area)) body.area = area
    }
    if (params.image) body.images = [{ image_url: params.image }]
    const payload = await request('minimax', `${MINIMAX_BASE}/v1/images/generations`, {
      method: 'POST',
      headers: this._headers(keys),
      body,
      // 官方说明服务端最多等 600 秒，且不幂等：客户端超时后重试会再计费一次。
      timeoutMs: 600_000,
    })
    const data = pick(payload, 'data') ?? []
    const urls = data.map(item => item?.url).filter(value => typeof value === 'string' && value !== '')
    if (urls.length === 0) {
      // 全部失败时上游仍可能回 200，逐项 error 才是真正的失败原因。
      const firstError = data.find(item => item?.error)?.error
      throw new ProviderError(
        'minimax',
        firstError ? `图片生成失败：${firstError.message ?? firstError.code}` : '上游没有返回图片地址',
        { detail: JSON.stringify(payload).slice(0, 800) },
      )
    }
    return { kind: 'image', url: urls[0], extraUrls: urls.slice(1), meta: { model, size: data[0]?.size } }
  },

  /**
   * MiniMax-H3 视频：走 /v2/video_generation（v2 多模态 content[] 协议）。
   *
   * 与 v1 的关键差别：
   *   - 输入是 content[] 数组，text 必填，图生视频用 image_url + role=first_frame；
   *   - 分辨率只有 768P / 2K（没有 1080P），时长 4~15 秒整数；
   *   - 文生视频 ratio 必填且不能是 adaptive；图生视频 ratio 恒为 adaptive；
   *   - 成功后直接给 task.content.url，v1 那套「file_id 再换下载地址」不再需要。
   */
  async videoStart(keys, params) {
    const model = params.model || 'MiniMax-H3'
    const content = [{ type: 'text', text: params.prompt }]
    const hasImage = typeof params.image === 'string' && params.image !== ''
    if (hasImage) {
      content.push({ type: 'image_url', image_url: { url: params.image }, role: params.role || 'first_frame' })
    }
    // 图生视频的宽高比由首帧图决定，只能是 adaptive；文生视频必须给具体比例。
    const ratio = hasImage ? 'adaptive' : (params.ratio && params.ratio !== 'adaptive' ? params.ratio : '16:9')
    // H3 只有 768P / 2K；设置页里存的旧档位（480P / 1080P）要折算，否则上游 400。
    const requested = String(params.resolution || '2K').toUpperCase()
    const resolution = requested === '480P' || requested === '768P' ? '768P' : '2K'
    const duration = Math.min(15, Math.max(4, Math.round(Number(params.duration) || 5)))
    const payload = this._check(await request('minimax', `${MINIMAX_BASE}/v2/video_generation`, {
      method: 'POST',
      headers: this._headers(keys),
      body: { model, content, resolution, duration, ratio },
    }))
    const taskId = payload.task_id ?? pick(payload, 'task.id')
    if (!taskId) throw new ProviderError('minimax', '上游没有返回任务 ID', { detail: JSON.stringify(payload).slice(0, 800) })
    return { taskId }
  },

  async videoPoll(keys, taskId) {
    const payload = this._check(await request('minimax', `${MINIMAX_BASE}/v2/query/video_generation/${encodeURIComponent(taskId)}`, {
      headers: this._headers(keys),
    }))
    const status = String(pick(payload, 'task.status') ?? payload.status ?? '')
    if (status === 'succeeded') {
      const url = pick(payload, 'task.content.url') ?? payload.content?.url
      if (!url) throw new ProviderError('minimax', '任务成功但没有视频地址', { detail: JSON.stringify(payload).slice(0, 800) })
      // v2 直接给下载地址，不需要像 v1 那样再换一次 file_id。
      return { done: true, failed: false, url, status }
    }
    if (status === 'failed' || status === 'cancelled' || status === 'canceled' || status === 'expired') {
      const reason = pick(payload, 'task.error') ?? payload.error
      const message = typeof reason === 'string' ? reason : (reason?.message ?? JSON.stringify(reason ?? {}))
      return { done: false, failed: true, status, error: String(message).slice(0, 400) }
    }
    // 拿不到 status 说明这次查询本身有问题（响应形状不对、任务不存在等）。
    // 绝不能返回 queued：那样外层会一直轮询到 540 秒死线，最后只报「等待出片超时」，
    // 真正的失败原因被丢掉，用户完全看不出是余额不足还是 taskId 写错了。
    if (status === '') {
      throw new ProviderError(
        'minimax',
        '查询任务状态失败：上游没有返回任务状态（可能是任务不存在、鉴权或配额问题）。',
        { detail: JSON.stringify(payload).slice(0, 800) },
      )
    }
    return { done: false, failed: false, status }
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
        model: params.model || 'speech-2.8-hd',
        text: params.text,
        stream: false,
        voice_setting: {
          voice_id: params.speaker || 'Chinese (Mandarin)_Warm_Bestie',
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
      body.model = params.model || 'speech-2.8-hd'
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

/**
 * 阿里 CosyVoice v3 官方中文普通话系统音色目录。
 *
 * 来源：https://docs.bailian.console.aliyun.com/zh/model-studio/cosyvoice-voice-list
 * 仅保留「中文（普通话）」音色（排除纯方言与纯外语）；v3.5 不支持系统音色。
 * models 字段标注该系统音色受哪些模型支持（v3-plus 仅支持 longanyang / longanhuan）。
 */
export const ALIYUN_SYSTEM_VOICES = [
  // 社交陪伴（标杆音色）
  { id: 'longqiang_v3', label: '龙嫱 · 浪漫风情女', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longanyang', label: '龙安洋 · 阳光大男孩', scene: '社交陪伴（标杆）', models: ['cosyvoice-v3-flash', 'cosyvoice-v3-plus'] },
  { id: 'longanhuan_v3', label: '龙安欢（V3）· 欢脱元气女', scene: '社交陪伴（标杆）', models: ['cosyvoice-v3-flash'] },
  { id: 'longanhuan', label: '龙安欢 · 欢脱元气女', scene: '社交陪伴（标杆）', models: ['cosyvoice-v3-flash', 'cosyvoice-v3-plus'] },
  // 社交陪伴
  { id: 'longantai_v3', label: '龙安台 · 嗲甜台湾女', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longhua_v3', label: '龙华 · 元气甜美女', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longcheng_v3', label: '龙橙 · 智慧青年男', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longze_v3', label: '龙泽 · 温暖元气男', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longzhe_v3', label: '龙哲 · 呆板大暖男', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longyan_v3', label: '龙颜 · 温暖春风女', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longxing_v3', label: '龙星 · 温婉邻家女', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longtian_v3', label: '龙天 · 磁性理智男', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longwan_v3', label: '龙婉 · 细腻柔声女', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longfeifei_v3', label: '龙菲菲 · 甜美娇气女', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longhao_v3', label: '龙浩 · 多情忧郁男', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longanrou_v3', label: '龙安柔 · 温柔闺蜜女', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longhan_v3', label: '龙寒 · 温暖痴情男', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longanzhi_v3', label: '龙安智 · 睿智轻熟男', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longanling_v3', label: '龙安灵 · 思维灵动女', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longanya_v3', label: '龙安雅 · 高雅气质女', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  { id: 'longanqin_v3', label: '龙安亲 · 亲和活泼女', scene: '社交陪伴', models: ['cosyvoice-v3-flash'] },
  // 语音助手
  { id: 'longxiaochun_v3', label: '龙小淳 · 知性积极女', scene: '语音助手', models: ['cosyvoice-v3-flash'] },
  { id: 'longxiaoxia_v3', label: '龙小夏 · 沉稳权威女', scene: '语音助手', models: ['cosyvoice-v3-flash'] },
  { id: 'longyumi_v3', label: 'YUMI · 正经青年女', scene: '语音助手', models: ['cosyvoice-v3-flash'] },
  { id: 'longanyun_v3', label: '龙安昀 · 居家暖男', scene: '语音助手', models: ['cosyvoice-v3-flash'] },
  { id: 'longanwen_v3', label: '龙安温 · 优雅知性女', scene: '语音助手', models: ['cosyvoice-v3-flash'] },
  { id: 'longanli_v3', label: '龙安莉 · 利落从容女', scene: '语音助手', models: ['cosyvoice-v3-flash'] },
  { id: 'longanlang_v3', label: '龙安朗 · 清爽利落男', scene: '语音助手', models: ['cosyvoice-v3-flash'] },
  { id: 'longyingmu_v3', label: '龙应沐 · 优雅知性女', scene: '语音助手', models: ['cosyvoice-v3-flash'] },
  // 有声书
  { id: 'longmiao_v3', label: '龙妙 · 抑扬顿挫女', scene: '有声书', models: ['cosyvoice-v3-flash'] },
  { id: 'longsanshu_v3', label: '龙三叔 · 沉稳质感男', scene: '有声书', models: ['cosyvoice-v3-flash'] },
  { id: 'longyuan_v3', label: '龙媛 · 温暖治愈女', scene: '有声书', models: ['cosyvoice-v3-flash'] },
  { id: 'longyue_v3', label: '龙悦 · 温暖磁性女', scene: '有声书', models: ['cosyvoice-v3-flash'] },
  { id: 'longxiu_v3', label: '龙修 · 博才说书男', scene: '有声书', models: ['cosyvoice-v3-flash'] },
  { id: 'longnan_v3', label: '龙楠 · 睿智青年男', scene: '有声书', models: ['cosyvoice-v3-flash'] },
  { id: 'longwanjun_v3', label: '龙婉君 · 细腻柔声女', scene: '有声书', models: ['cosyvoice-v3-flash'] },
  { id: 'longyichen_v3', label: '龙逸尘 · 洒脱活力男', scene: '有声书', models: ['cosyvoice-v3-flash'] },
  { id: 'longlaobo_v3', label: '龙老伯 · 沧桑岁月爷', scene: '有声书', models: ['cosyvoice-v3-flash'] },
  { id: 'longlaoyi_v3', label: '龙老姨 · 烟火从容阿姨', scene: '有声书', models: ['cosyvoice-v3-flash'] },
  // 客服
  { id: 'longyingxun_v3', label: '龙应询 · 年轻青涩男', scene: '客服', models: ['cosyvoice-v3-flash'] },
  { id: 'longyingjing_v3', label: '龙应静 · 低调冷静女', scene: '客服', models: ['cosyvoice-v3-flash'] },
  { id: 'longyingling_v3', label: '龙应聆 · 温和共情女', scene: '客服', models: ['cosyvoice-v3-flash'] },
  { id: 'longyingtao_v3', label: '龙应桃 · 温柔淡定女', scene: '客服', models: ['cosyvoice-v3-flash'] },
  // 新闻播报
  { id: 'longshuo_v3', label: '龙硕 · 博才干练男', scene: '新闻播报', models: ['cosyvoice-v3-flash'] },
  { id: 'longshu_v3', label: '龙书 · 沉稳青年男', scene: '新闻播报', models: ['cosyvoice-v3-flash'] },
  { id: 'loongbella_v3', label: 'Bella3.0 · 精准干练女', scene: '新闻播报', models: ['cosyvoice-v3-flash'] },
  // 直播带货
  { id: 'longanran_v3', label: '龙安燃 · 活泼质感女', scene: '直播带货', models: ['cosyvoice-v3-flash'] },
  { id: 'longanxuan_v3', label: '龙安宣 · 经典直播女', scene: '直播带货', models: ['cosyvoice-v3-flash'] },
  // 短视频配音
  { id: 'longjiqi_v3', label: '龙机器 · 呆萌机器人', scene: '短视频配音', models: ['cosyvoice-v3-flash'] },
  { id: 'longhouge_v3', label: '龙猴哥 · 经典猴哥', scene: '短视频配音', models: ['cosyvoice-v3-flash'] },
  { id: 'longdaiyu_v3', label: '龙黛玉 · 娇率才女音', scene: '短视频配音', models: ['cosyvoice-v3-flash'] },
  // 童声 / 消费电子
  { id: 'longhuhu_v3', label: '龙呼呼 · 天真烂漫女童', scene: '童声', models: ['cosyvoice-v3-flash'] },
  { id: 'longpaopao_v3', label: '龙泡泡 · 飞天泡泡音', scene: '童声', models: ['cosyvoice-v3-flash'] },
  { id: 'longjielidou_v3', label: '龙杰力豆 · 阳光顽皮男', scene: '童声', models: ['cosyvoice-v3-flash'] },
  { id: 'longxian_v3', label: '龙仙 · 豪放可爱女', scene: '童声', models: ['cosyvoice-v3-flash'] },
  { id: 'longling_v3', label: '龙铃 · 稚气呆板女', scene: '童声', models: ['cosyvoice-v3-flash'] },
  { id: 'longshanshan_v3', label: '龙闪闪 · 戏剧化童声', scene: '童声', models: ['cosyvoice-v3-flash'] },
  { id: 'longniuniu_v3', label: '龙牛牛 · 阳光男童声', scene: '童声', models: ['cosyvoice-v3-flash'] },
  // 诗词朗诵 / 电话销售
  { id: 'longfei_v3', label: '龙飞 · 热血磁性男', scene: '诗词朗诵', models: ['cosyvoice-v3-flash'] },
  { id: 'longyingxiao_v3', label: '龙应笑 · 清甜推销女', scene: '电话销售', models: ['cosyvoice-v3-flash'] },
]

/**
 * MiniMax 语音合成的官方中文普通话系统音色目录。
 *
 * 来源：https://platform.minimax.cn/docs/faq/system-voice-id
 * 只保留「中文 (普通话)」音色：排除粤语，以及英 / 日 / 韩 / 西 / 葡 / 法等外语音色。
 * models 字段标注该音色受哪些模型支持；这里列出的都是 speech-2.8 系列通用音色。
 */
export const MINIMAX_SYSTEM_VOICES = [
  // 经典音色
  { id: 'male-qn-qingse', label: '青涩青年音色', scene: '经典音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'male-qn-jingying', label: '精英青年音色', scene: '经典音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'male-qn-badao', label: '霸道青年音色', scene: '经典音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'male-qn-daxuesheng', label: '青年大学生音色', scene: '经典音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'female-shaonv', label: '少女音色', scene: '经典音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'female-yujie', label: '御姐音色', scene: '经典音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'female-chengshu', label: '成熟女性音色', scene: '经典音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'female-tianmei', label: '甜美女性音色', scene: '经典音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  // 精品音色（beta）
  { id: 'male-qn-qingse-jingpin', label: '青涩青年音色-beta', scene: '精品音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'male-qn-jingying-jingpin', label: '精英青年音色-beta', scene: '精品音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'male-qn-badao-jingpin', label: '霸道青年音色-beta', scene: '精品音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'male-qn-daxuesheng-jingpin', label: '青年大学生音色-beta', scene: '精品音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'female-shaonv-jingpin', label: '少女音色-beta', scene: '精品音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'female-yujie-jingpin', label: '御姐音色-beta', scene: '精品音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'female-chengshu-jingpin', label: '成熟女性音色-beta', scene: '精品音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'female-tianmei-jingpin', label: '甜美女性音色-beta', scene: '精品音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  // 童声 / 角色
  { id: 'clever_boy', label: '聪明男童', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'cute_boy', label: '可爱男童', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'lovely_girl', label: '萌萌女童', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'cartoon_pig', label: '卡通猪小琪', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'bingjiao_didi', label: '病娇弟弟', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'junlang_nanyou', label: '俊朗男友', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'chunzhen_xuedi', label: '纯真学弟', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'lengdan_xiongzhang', label: '冷淡学长', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'badao_shaoye', label: '霸道少爷', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'tianxin_xiaoling', label: '甜心小玲', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'qiaopi_mengmei', label: '俏皮萌妹', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'wumei_yujie', label: '妩媚御姐', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'diadia_xuemei', label: '嗲嗲学妹', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'danya_xuejie', label: '淡雅学姐', scene: '童声与角色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  // 中文（普通话）现代音色
  { id: 'Chinese (Mandarin)_Warm_Bestie', label: '温暖闺蜜', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Reliable_Executive', label: '沉稳高管', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_News_Anchor', label: '新闻女声', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Mature_Woman', label: '傲娇御姐', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Unrestrained_Young_Man', label: '不羁青年', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Arrogant_Miss', label: '嚣张小姐', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Robot_Armor', label: '机械战甲', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Kind-hearted_Antie', label: '热心大婶', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_HK_Flight_Attendant', label: '港普空姐', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Humorous_Elder', label: '搞笑大爷', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Gentleman', label: '温润男声', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Male_Announcer', label: '播报男声', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Sweet_Lady', label: '甜美女声', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Southern_Young_Man', label: '南方小哥', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Wise_Women', label: '阅历姐姐', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Gentle_Youth', label: '温润青年', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Warm_Girl', label: '温暖少女', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Kind-hearted_Elder', label: '花甲奶奶', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Cute_Spirit', label: '憨憨萌兽', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Radio_Host', label: '电台男主播', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Lyrical_Voice', label: '抒情男声', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Straightforward_Boy', label: '率真弟弟', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Sincere_Adult', label: '真诚青年', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Gentle_Senior', label: '温柔学姐', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Stubborn_Friend', label: '嘴硬竹马', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Crisp_Girl', label: '清脆少女', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Pure-hearted_Boy', label: '清澈邻家弟弟', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
  { id: 'Chinese (Mandarin)_Soft_Girl', label: '柔和少女', scene: '现代音色', models: ['speech-2.8-hd', 'speech-2.8-turbo'] },
]

/** MiniMax 语音合成的出厂默认音色。 */
export const MINIMAX_DEFAULT_VOICE = 'Chinese (Mandarin)_Warm_Bestie'

/**
 * 字节豆包语音合成 3.0 的官方简体中文系统音色目录。
 *
 * 来源：https://docs.volcengine.com/docs/doubao-voice/voice-list-3-0-1
 * 只保留「中文」音色：排除各地方言（粤语 / 长沙话 / 河南话 / 四川话等）与英语言音色。
 * 3.0 的中文音色本身也具备英文朗读能力，按官方说明英文场景更推荐英文音色，这里不收。
 * models 字段表示该音色受哪些模型支持；seed-tts-3.0 这一组全部适用。
 */
export const BYTEDANCE_SYSTEM_VOICES = [
  // 通用场景
  { id: 'multi_female_jiaochuannv_v3_uranus_bigtts', label: '娇喘女 3.0 · 柔美亲密女声', scene: '角色扮演', models: ['seed-tts-3.0'] },
  { id: 'multi_female_tuanzi_v3_uranus_bigtts', label: '团子 3.0', scene: '通用场景', models: ['seed-tts-3.0'] },
  { id: 'multi_male_taocheng_v3_uranus_bigtts', label: '小天 3.0', scene: '通用场景', models: ['seed-tts-3.0'] },
  { id: 'multi_male_m191_v3_uranus_bigtts', label: '云舟 3.0', scene: '通用场景', models: ['seed-tts-3.0'] },
  { id: 'multi_female_zhixingnv_v3_uranus_bigtts', label: '知性女声 3.0', scene: '通用场景', models: ['seed-tts-3.0'] },
  { id: 'multi_female_xinlingjitang_v3_uranus_bigtts', label: '心灵鸡汤 3.0', scene: '通用场景', models: ['seed-tts-3.0'] },
  { id: 'multi_female_wenrouxiaoya_v3_uranus_bigtts', label: '温柔小雅 3.0', scene: '通用场景', models: ['seed-tts-3.0'] },
  { id: 'multi_male_youyoujunzi_v3_uranus_bigtts', label: '悠悠君子 3.0', scene: '通用场景', models: ['seed-tts-3.0'] },
  { id: 'multi_female_wenroushunv_v3_uranus_bigtts', label: '温柔淑女 3.0 · 豆包同款', scene: '通用场景', models: ['seed-tts-3.0'] },
  { id: 'multi_male_yangguangqingnian_v3_uranus_bigtts', label: '阳光青年 3.0', scene: '通用场景', models: ['seed-tts-3.0'] },
  // 客服场景
  { id: 'multi_female_kefunvsheng_v3_uranus_bigtts', label: '暖阳女声 3.0', scene: '客服场景', models: ['seed-tts-3.0'] },
  { id: 'multi_female_huoliyingxiao_nv_v3_uranus_bigtts', label: '活力小满 3.0', scene: '客服场景', models: ['seed-tts-3.0'] },
  { id: 'multi_female_wenroucuishou_lingling_v3_uranus_bigtts', label: '外呼凌凌 3.0', scene: '客服场景', models: ['seed-tts-3.0'] },
  { id: 'multi_female_jietingkefu_wanjun_v3_uranus_bigtts', label: '客服婉君 3.0', scene: '客服场景', models: ['seed-tts-3.0'] },
  { id: 'multi_female_yingxiaokefu_xiaonan_v3_uranus_bigtts', label: '营销小楠 3.0', scene: '客服场景', models: ['seed-tts-3.0'] },
  // 教学场景
  { id: 'multi_female_yingyujiaoxue_v3_uranus_bigtts', label: 'Tina老师 3.0', scene: '教学场景', models: ['seed-tts-3.0'] },
  // 有声阅读
  { id: 'multi_female_xiaoxue_v3_uranus_bigtts', label: '儿童绘本 3.0', scene: '有声阅读', models: ['seed-tts-3.0'] },
  { id: 'multi_male_xuanyijieshuo_v3_uranus_bigtts', label: '悬疑解说 3.0 · 抖音同款', scene: '有声阅读', models: ['seed-tts-3.0'] },
  { id: 'multi_female_shaoergushi_v3_uranus_bigtts', label: '少儿故事 3.0', scene: '有声阅读', models: ['seed-tts-3.0'] },
  { id: 'multi_male_shenyeboke_v3_uranus_bigtts', label: '深夜播客 3.0 · 剪映同款', scene: '有声阅读', models: ['seed-tts-3.0'] },
  { id: 'multi_male_qingcang_v3_uranus_bigtts', label: '擎苍 3.0 · 豆包同款', scene: '有声阅读', models: ['seed-tts-3.0'] },
  // 视频配音
  { id: 'multi_female_tvbnv_v3_uranus_bigtts', label: 'TVB女声 3.0 · 抖音同款', scene: '视频配音', models: ['seed-tts-3.0'] },
  { id: 'multi_male_yizhipiannan_v3_uranus_bigtts', label: '译制片男 3.0 · 抖音同款', scene: '视频配音', models: ['seed-tts-3.0'] },
  { id: 'multi_female_qiaopinv_v3_uranus_bigtts', label: '俏皮女声 3.0', scene: '视频配音', models: ['seed-tts-3.0'] },
  { id: 'multi_male_sunwukong_v3_uranus_bigtts', label: '猴哥 3.0 · 抖音同款', scene: '视频配音', models: ['seed-tts-3.0'] },
  { id: 'multi_female_peiqi_v3_uranus_bigtts', label: '佩奇猪 3.0 · 豆包同款', scene: '视频配音', models: ['seed-tts-3.0'] },
  { id: 'multi_male_ruyayichen_v3_uranus_bigtts', label: '儒雅逸辰 3.0', scene: '视频配音', models: ['seed-tts-3.0'] },
  { id: 'multi_female_mizai_v3_uranus_bigtts', label: '黑猫侦探社咪仔 3.0 · 抖音同款', scene: '视频配音', models: ['seed-tts-3.0'] },
  { id: 'multi_male_liangsangmengzai_v3_uranus_bigtts', label: '亮嗓萌仔 3.0', scene: '视频配音', models: ['seed-tts-3.0'] },
  { id: 'multi_female_liuchangnv_v3_uranus_bigtts', label: '流畅女声 3.0', scene: '视频配音', models: ['seed-tts-3.0'] },
  { id: 'multi_male_lanyinmianbao_v3_uranus_bigtts', label: '懒音绵宝 3.0', scene: '视频配音', models: ['seed-tts-3.0'] },
  // 陪聊
  { id: 'multi_female_chunribu_v3_uranus_bigtts', label: '春日部姐姐 3.0 · 剪映同款', scene: '陪聊', models: ['seed-tts-3.0'] },
  { id: 'multi_female_xiaohe_taiwan_v3_uranus_bigtts', label: '小何 3.0', scene: '陪聊', models: ['seed-tts-3.0'] },
  { id: 'multi_male_kailangdidi_v3_uranus_bigtts', label: '开朗弟弟 3.0 · 剪映同款', scene: '陪聊', models: ['seed-tts-3.0'] },
  // 角色扮演
  { id: 'multi_female_lingling_v3_uranus_bigtts', label: '玲玲 3.0 · 温柔亲切', scene: '角色扮演', models: ['seed-tts-3.0'] },
]

/** 豆包语音 3.0 的出厂默认音色。 */
export const BYTEDANCE_DEFAULT_VOICE = 'multi_female_jiaochuannv_v3_uranus_bigtts'

export const MODEL_CATALOG = {
  aliyun: {
    image: [
      { id: 'qwen-image-3.0-pro', label: '千问图像 3.0 Pro', note: '默认，旗舰画质，擅长文字渲染与复杂版面' },
      { id: 'qwen-image-3.0', label: '千问图像 3.0', note: '标准版，速度与性价比更好' },
    ],
    video: [
      { id: 'wan3.0-video-prime', label: '万相 3.0 Prime', note: '默认，All-in-One 有声视频，画质最好' },
      { id: 'wan3.0-video', label: '万相 3.0', note: 'All-in-One 有声视频，更快' },
    ],
    tts: [
      { id: 'cosyvoice-v3-flash', label: 'CosyVoice v3 Flash', note: '默认，支持 60 个普通话系统音色，快且便宜' },
      { id: 'cosyvoice-v3-plus', label: 'CosyVoice v3 Plus', note: '支持标杆系统音色（龙安洋 / 龙安欢）与复刻音色' },
      { id: 'cosyvoice-v3.5-plus', label: 'CosyVoice v3.5 Plus', note: '不支持系统音色，需复刻音色 ID' },
      { id: 'cosyvoice-v3.5-flash', label: 'CosyVoice v3.5 Flash', note: '更快；不支持系统音色，需复刻音色 ID' },
    ],
    voiceClone: [
      { id: 'cosyvoice-v3.5-plus', label: 'CosyVoice v3.5 Plus', note: '默认，复刻质量最好' },
      { id: 'cosyvoice-v3.5-flash', label: 'CosyVoice v3.5 Flash', note: '复刻更快' },
      { id: 'cosyvoice-v3-plus', label: 'CosyVoice v3 Plus', note: 'v3 复刻音色' },
      { id: 'cosyvoice-v3-flash', label: 'CosyVoice v3 Flash', note: 'v3 快速复刻' },
    ],
  },
  bytedance: {
    image: [
      { id: 'doubao-seedream-5-5-261028', label: 'Doubao-Seedream-5.5', note: '默认，新一代专业生图与精准编辑' },
    ],
    video: [
      { id: 'doubao-seedance-2-5-260628', label: 'Doubao-Seedance-2.5', note: '默认，支持有声视频与最长 30 秒叙事' },
      { id: 'doubao-seedance-2-5-flash-261115', label: 'Doubao-Seedance-2.5-flash', note: '更快更省' },
    ],
    tts: [
      { id: 'seed-tts-3.0', label: 'Doubao-Seed-TTS-3.0', note: '默认，豆包语音合成模型 3.0' },
    ],
    voiceClone: [
      { id: 'seed-icl-2.0', label: '声音复刻 2.0', note: '默认，效果最好' },
      { id: 'seed-icl-1.0', label: '声音复刻 1.0', note: '兼容旧音色槽位' },
    ],
  },
  minimax: {
    image: [
      { id: 'MiniMax-H3-Image', label: 'MiniMax-H3-Image', note: '默认，文生图与图片编辑，最高 4K 档位' },
    ],
    video: [
      { id: 'MiniMax-H3', label: 'MiniMax-H3', note: '默认，多模态生视频，768P / 2K，4~15 秒' },
    ],
    tts: [
      { id: 'speech-2.8-hd', label: 'speech 2.8 HD', note: '默认，高音质，支持语气词标签' },
      { id: 'speech-2.8-turbo', label: 'speech 2.8 Turbo', note: '更快更省' },
    ],
    voiceClone: [
      { id: 'speech-2.8-hd', label: 'speech 2.8 HD', note: '默认' },
      { id: 'speech-2.8-turbo', label: 'speech 2.8 Turbo', note: '试听更快' },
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
