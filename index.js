/**
 * Media Studio 的 Host 半。
 *
 * 两件事：
 *   1. 给设置页一条同源 HTTP 路由，读写本机凭证（`/media-studio/api`）。
 *   2. 注册四个 agent 工具，让用户在对话里直接生成图片、视频、语音。
 *
 * 密钥只解析在 Host 进程里：浏览器拿到的永远只是「配没配」的布尔值。
 */

import { appendFile, mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { extname, join, resolve as resolvePath, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ALIYUN_SYSTEM_VOICES, BYTEDANCE_DEFAULT_VOICE, BYTEDANCE_SYSTEM_VOICES, capabilityMatrix, MINIMAX_DEFAULT_VOICE, MINIMAX_SYSTEM_VOICES, MODEL_CATALOG, ProviderError, providers } from './providers.js'

/** 设置页调用的唯一前缀。 */
const API_PREFIX = '/media-studio/api'

/** 产物文件对外服务的前缀：聊天里显示的图片/视频就走这里。 */
const FILES_PREFIX = '/media-studio/files'

/** 未配置存储位置时的默认目录。 */
const DEFAULT_MEDIA_DIR = join(tmpdir(), 'dsh-media-studio')

/** 设置文件名，放在 DSH_HOME 下与其它插件数据并列。 */
const SETTINGS_BASENAME = 'media-studio.json'

/** 三个服务商的显示顺序。 */
const PROVIDER_ORDER = ['aliyun', 'bytedance', 'minimax']

/** 每个服务商各自支持哪几项，写进工具描述让 Agent 知道该怎么选。 */
const CAPABILITY_ORDER = ['image', 'video', 'tts', 'voiceClone']

/** 各服务商允许的默认生成参数枚举。 */
const PROVIDER_DEFAULT_OPTIONS = {
  aliyun: {
    imageQuality: ['1K', '2K'],
    videoResolution: ['480P', '720P', '1080P'],
  },
  bytedance: {
    imageQuality: ['1K', '2K', '4K'],
    videoResolution: ['480P', '720P', '1080P'],
  },
  minimax: {
    // H3-Image 的宽高比由模型按内容决定（auto）或按 X:Y 指定（1:3 ~ 3:1）。
    imageAspectRatio: ['auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'],
    // H3-Image 的面积档位，对应上游的 area。
    imageQuality: ['1K', '2K', '4K'],
    // H3 视频只有 768P / 2K 两档。
    videoResolution: ['768P', '2K'],
  },
}

/**
 * 字节默认音色的「用户主动留空」哨兵。
 *
 * 必须是一个不可能出现在真实 voice_type 里的值：旧版文本框留下的裸空串 "" 会被
 * readSettings 当成遗留数据升级成出厂默认，所以「我确实要留空」得另存一个显式标记。
 */
const PROVIDER_CHOICE = '__provider__'

/** 按服务商分开保存的出厂默认生成参数。 */
const DEFAULT_GENERATION = {
  aliyun: {
    imageQuality: '1K',
    videoResolution: '1080P',
    // 阿里不同语音模型支持的音色集合互不相同，按模型 ID 分别保存默认音色。
    ttsVoices: {
      'cosyvoice-v3-flash': 'longqiang_v3',
      'cosyvoice-v3-plus': 'longanyang',
      'cosyvoice-v3.5-plus': '',
      'cosyvoice-v3.5-flash': '',
    },
  },
  bytedance: {
    imageQuality: '2K',
    videoResolution: '720P',
    // 豆包语音 3.0 的默认系统音色（官方简体中文列表，见 BYTEDANCE_SYSTEM_VOICES）。
    ttsVoice: BYTEDANCE_DEFAULT_VOICE,
  },
  minimax: {
    imageAspectRatio: 'auto',
    imageQuality: '2K',
    videoResolution: '2K',
    // MiniMax 官方中文普通话音色（见 MINIMAX_SYSTEM_VOICES）。
    ttsVoice: MINIMAX_DEFAULT_VOICE,
  },
}

function defaultGenerationClone() {
  return {
    aliyun: {
      ...DEFAULT_GENERATION.aliyun,
      ttsVoices: { ...DEFAULT_GENERATION.aliyun.ttsVoices },
    },
    bytedance: { ...DEFAULT_GENERATION.bytedance },
    minimax: { ...DEFAULT_GENERATION.minimax },
  }
}

/** 需要保存的密钥字段；每项是一个 credential reference 名。 */
const KEY_REFS = {
  dashscopeApiKey: 'DASHSCOPE_API_KEY',
  arkApiKey: 'ARK_API_KEY',
  speechApiKey: 'SPEECH_API_KEY',
  minimaxApiKey: 'MINIMAX_API_KEY',
}

/**
 * 本机已存在的同类凭证引用。
 *
 * 很多用户早就在别的插件里配过同一家的 key（模型供应商那里的
 * `MINIMAX_CN_API_KEY`、`ALIBABA_API_KEY`、`BYTEDANCE_API_KEY`）。与其让人再抄一遍，
 * 这里按顺序找一个已有的值来用；插件自己的引用名始终优先。
 */
const KEY_ALIASES = {
  dashscopeApiKey: ['DASHSCOPE_API_KEY', 'ALIBABA_API_KEY', 'QWEN_API_KEY'],
  arkApiKey: ['ARK_API_KEY', 'VOLCENGINE_API_KEY', 'BYTEDANCE_ARK_API_KEY'],
  speechApiKey: ['SPEECH_API_KEY', 'DOUBAO_SPEECH_API_KEY'],
  minimaxApiKey: ['MINIMAX_API_KEY', 'MINIMAX_CN_API_KEY', 'MINIMAX_GLOBAL_API_KEY'],
}

const BODY_LIMIT = 64 * 1024 * 1024

/** 读取有上限的 JSON 请求体；超限不 destroy，让 413 能真正回给浏览器。 */
async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > BODY_LIMIT) {
      const error = new Error('请求体过大')
      error.code = 'too-large'
      throw error
    }
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  return JSON.parse(text)
}

function send(res, status, body, { private: isPrivate = false } = {}) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': isPrivate ? 'no-store' : 'no-cache',
  })
  res.end(payload)
}

/**
 * 只信任本机 host 与同源 Origin，挡住 DNS rebinding 与跨站取用。
 *
 * 桌面 App 的内嵌窗口不一定带 http 源：页面可能来自 file:// 这类 opaque 源，
 * 写请求要么没有 Origin，要么就是字面量 "null"。按 Origin 一刀切会把设置页的
 * 每个写操作都打成 403，表现就是「勾选框自己弹回去」。
 *
 * 真正的网页跨站请求有两条可靠特征：带真实 Origin，且 Sec-Fetch-Site 是
 * cross-site。所以：写请求只要 Sec-Fetch-Site 明说 cross-site 就拒；Origin 是
 * 远端 http(s) 源也拒；其余（缺 Origin、null、自定义协议）放行。
 * 读请求不查 cross-site，否则桌面壳里的 <img> 取不到产物图。
 */
function trusted(req) {
  const host = req.headers.host ?? ''
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
  const localHost = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
  if (!localHost) return 'host-not-trusted'

  const mutating = req.method !== 'GET' && req.method !== 'HEAD'
  const site = String(req.headers['sec-fetch-site'] ?? '').toLowerCase()
  if (mutating && site === 'cross-site') return 'origin-not-trusted'

  const origin = req.headers.origin
  if (origin === undefined || origin === 'null') return undefined
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      // 桌面壳的自定义协议：不是网页，谈不上跨站伪造。
      return undefined
    }
    const originHost = parsed.hostname
    const localOrigin = originHost === '127.0.0.1' || originHost === 'localhost' || originHost === '::1'
    return localOrigin ? undefined : 'origin-not-trusted'
  } catch {
    return 'origin-not-trusted'
  }
}

/**
 * 记一条被拒的请求。
 *
 * 这类拒绝发生在写盘之前，页面上只表现为「操作没生效」，光靠猜定位不了，
 * 所以把关键头留痕。失败也只是少一条诊断，不能影响主路径。
 * 注意：不能借插件闭包里的 settingsPath()，这里在模块作用域。
 */
async function logReject(req, reason) {
  try {
    const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
    const line = JSON.stringify({
      at: new Date().toISOString(),
      reason,
      method: req.method,
      path: req.url,
      host: req.headers.host ?? null,
      origin: req.headers.origin ?? null,
      site: req.headers['sec-fetch-site'] ?? null,
      referer: req.headers.referer ?? null,
    })
    await appendFile(join(home, 'media-studio-rejects.log'), `${line}\n`, 'utf8')
  } catch { /* 诊断日志失败不影响响应 */ }
}

/** 结果代理的地址白名单：拒绝回环与常见内网段。 */
function isPrivateHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host === '::1' || host.endsWith('.localhost')) return true
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (v4 !== null) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    if (a === 127 || a === 10 || a === 0) return true
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 169 && b === 254) return true
    return false
  }
  if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true
  return false
}

/**
 * 本插件产物文件名：media-<ISO 时间戳>-<6 位随机>.<扩展名>。轮转清理只认这个形状。
 *
 * 时间戳来自 `new Date().toISOString().replace(/[:.]/g, '-')`，形如 2026-12-05T14-57-58-777Z，
 * 里面带字母 T 和 Z —— 只用 [\d-] 会一个都匹配不到，导致清理彻底失效、产物无限堆积。
 */
const OWNED_FILE = /^media-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-z0-9]{6}\.[A-Za-z0-9]+$/

/** 把一段 base64 产物落盘，返回本地绝对路径、file:// 地址与服务地址。 */
async function saveMedia(base64, extension, directory, { maxFiles = 400 } = {}) {
  await mkdir(directory, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const name = `media-${stamp}-${Math.random().toString(36).slice(2, 8)}.${extension}`
  const path = join(directory, name)
  await writeFile(path, Buffer.from(base64, 'base64'))
  // 目录只留最近的一批，避免长期使用时无限堆积。
  //
  // 只清理本插件自己产出的文件：存储目录是用户任选的（可能指向照片文件夹），
  // 按 mtime 无差别删除会把用户自己的旧照片删掉，而且是在一次成功的生成之后静默发生的。
  try {
    const entries = await Promise.all(
      (await readdir(directory))
        .filter(entry => OWNED_FILE.test(entry))
        .map(async entry => {
          const full = join(directory, entry)
          const info = await stat(full).catch(() => undefined)
          return info === undefined || !info.isFile() ? undefined : { full, at: info.mtimeMs }
        }),
    )
    const alive = entries.filter(entry => entry !== undefined).sort((a, b) => b.at - a.at)
    for (const stale of alive.slice(maxFiles)) await unlink(stale.full).catch(() => undefined)
  } catch {
    // 清理失败不该让一次成功的生成失败。
  }
  return { path, url: pathToFileURL(path).href, name }
}

/** 产物服务地址：聊天 Markdown 里用这个，浏览器才能直接渲染。 */
function servedUrl(name) {
  return `${FILES_PREFIX}/${encodeURIComponent(name)}`
}

/** 远程地址取回成 base64，供工具把远端图/音当输入用。 */
async function fetchAsBase64(target) {
  let parsed
  try {
    parsed = new URL(target)
  } catch {
    throw new ProviderError('media-studio', `无效的地址：${target}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ProviderError('media-studio', '只支持 http(s) 地址')
  }
  if (isPrivateHost(parsed.hostname)) {
    throw new ProviderError('media-studio', '拒绝访问本机或内网地址')
  }
  const response = await fetch(target, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new ProviderError('media-studio', `取回失败：${response.status}`)
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.length > 20 * 1024 * 1024) throw new ProviderError('media-studio', '输入文件超过 20 MB')
  return { base64: buffer.toString('base64'), mime: response.headers.get('content-type') ?? 'application/octet-stream' }
}

/** 一段文字说明某个服务商现在缺什么，供工具报错时用。 */
function missingKeyHint(capability) {
  const need = {
    image: 'DASHSCOPE_API_KEY / ARK_API_KEY / MINIMAX_API_KEY 任一',
    video: 'DASHSCOPE_API_KEY / ARK_API_KEY / MINIMAX_API_KEY 任一',
    tts: 'DASHSCOPE_API_KEY、SPEECH_API_KEY、MINIMAX_API_KEY 任一',
    voiceClone: 'DASHSCOPE_API_KEY、SPEECH_API_KEY、MINIMAX_API_KEY 任一',
  }[capability]
  return `还没有任何服务商配好这项能力要用的 Key（需要 ${need}）。请让用户在设置的「多媒体生成」页里填。`
}

// ---------------------------------------------------------------------------
// 参数约束与校验
//
// 生成是花钱的操作。用户给的参数超出了所选「服务商 + 模型」的支持范围时，过去是静默
// 夹取（要 3 秒悄悄改成 4 秒就出片了）。这里把各家 / 各模型的合法区间集中成表，由
// 校验函数算出「哪里不合法、合法范围是什么、建议改成什么」，改不改交给用户决定。
//
// 这三个函数是纯函数、放在模块作用域，以便 selftest.mjs 直接 import 来测。
// ---------------------------------------------------------------------------

/** 各服务商 / 模型的参数约束。视频 duration 按服务商区分；resolution 需要精确到模型。 */
const VIDEO_CONSTRAINTS = {
  aliyun:    { duration: [4, 30], resolutions: ['480P', '720P', '1080P'] },
  bytedance: { duration: [4, 30], resolutions: ['480P', '720P', '1080P'] },
  minimax:   { duration: [4, 15], resolutions: ['768P', '2K'] },
}

/** 个别模型的清晰度取值与同家其他模型不同，单独列出来。 */
const MODEL_RESOLUTIONS = {
  'doubao-seedance-2-5-flash-261115': ['480P', '720P'],
}

/** 三家视频共用的画面比例；adaptive 是否可用还要看各家自己的规则。 */
const COMMON_VIDEO_RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive']

/** 生图的质量 / 面积档位。 */
const IMAGE_TIERS = {
  aliyun: ['1K', '2K'],
  bytedance: ['1K', '2K', '4K'],
  minimax: ['1K', '2K', '4K'],
}

/** 具体像素尺寸（宽*高）的合法面积区间；没列出的服务商只接受档位写法。 */
const IMAGE_PIXEL_AREA = {
  aliyun: [512 * 512, 2560 * 2560],
  minimax: [655_360, 20_000_000],
}

/** 三家语音合成的语速区间。 */
const TTS_SPEED_RANGE = [0.5, 2.0]

/** 弹窗里把字段名说成人话。 */
const FIELD_LABELS = {
  duration: '时长',
  resolution: '清晰度',
  ratio: '比例',
  quality: '画质档位',
  size: '尺寸',
  count: '张数',
  speed: '语速',
}

/** 「宽*高」的具体像素尺寸，容忍 * / x / X / × 几种写法。 */
const PIXEL_SIZE_PATTERN = /^(\d+)\s*[*xX×]\s*(\d+)$/

/** 「X:Y」的比例写法（只有 MiniMax 生图认这个）。 */
const RATIO_SIZE_PATTERN = /^(\d+):(\d+)$/

/** 服务商显示名；未知 ID 也不该让校验函数抛。 */
function providerLabel(providerId) {
  return providers[providerId]?.label ?? String(providerId ?? '该服务商')
}

/** 把同一字段、同一原值、同一句提示的重复 issue 去掉（跨服务商对比时会撞）。 */
function uniqueIssues(issues) {
  const seen = new Set()
  const out = []
  for (const issue of issues) {
    const key = `${issue.field}|${String(issue.requested)}|${issue.message}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(issue)
  }
  return out
}

/** 在 1K / 2K / 4K 这类带数字的档位里挑最接近 requested 的一个。 */
function nearestTier(requested, tiers) {
  const value = Number.parseFloat(String(requested).replace(/[^0-9.]/g, ''))
  if (!Number.isFinite(value) || tiers.length === 0) return tiers[0]
  let best = tiers[0]
  let bestGap = Number.POSITIVE_INFINITY
  for (const tier of tiers) {
    const parsed = Number.parseFloat(String(tier).replace(/[^0-9.]/g, ''))
    const gap = Math.abs((Number.isFinite(parsed) ? parsed : 0) - value)
    if (gap < bestGap) {
      bestGap = gap
      best = tier
    }
  }
  return best
}

/** 具体像素尺寸越界时，按面积等比缩放出一个合法尺寸。 */
function suggestPixelSize(width, height, [min, max]) {
  const area = width * height
  if (area >= min && area <= max) return `${width}*${height}`
  const grow = area < min
  const scale = Math.sqrt((grow ? min : max) / Math.max(1, area))
  // 放大会向上取整、缩小会向下取整，免得多取一格又跌出区间。
  const fit = grow ? Math.ceil : Math.floor
  return `${Math.max(1, fit(width * scale))}*${Math.max(1, fit(height * scale))}`
}

/**
 * 各清晰度档位按高低排名，用来在合法列表里找「最接近的那一档」。
 *
 * 768P 与 720P 在实际观感与定价上几乎等价，给同一个排名，免得被当成「中间档」
 * 在两边各制造一次平手（那样 MiniMax 要 1080P 会被拽到 768P 而不是升到 2K）。
 */
const RESOLUTION_RANK = { '480P': 1, '720P': 2, '768P': 2, '1080P': 3, '2K': 4, '4K': 5 }

/**
 * 清晰度建议：在合法列表里挑与用户要求最接近的一档。
 *
 * 必须按「接近程度」而不是「列表第一个」：Seedance 2.5-flash 不支持 1080P，
 * 用户要 1080P 应该降到 720P（离得最近的高档），而不是掉到列表开头的 480P。
 * 平手时优先升档：用户要的是清晰度，能保住就别降。
 */
function suggestResolution(providerId, requested, allowed) {
  const upper = requested.toUpperCase()
  if (allowed.length === 0) return upper
  const wanted = RESOLUTION_RANK[upper]
  if (wanted === undefined) return allowed[0]
  let best = allowed[0]
  let bestGap = Infinity
  for (const item of allowed) {
    const rank = RESOLUTION_RANK[item] ?? 0
    const gap = Math.abs(rank - wanted)
    const bestRank = RESOLUTION_RANK[best] ?? 0
    if (gap < bestGap || (gap === bestGap && rank > bestRank)) {
      best = item
      bestGap = gap
    }
  }
  return best
}

/**
 * 校验生视频参数，返回 issues 数组。
 *
 * 未传的字段一律不校验——没说要什么就等于交给默认值，不该因为「没提」而拦人。
 * 每项形如 { field, requested, message, suggestion }，suggestion 是建议改成的值。
 */
function validateVideoArgs({ providerId, model, duration, resolution, ratio, hasImage }) {
  const issues = []
  const constraint = VIDEO_CONSTRAINTS[providerId]
  const [minDuration, maxDuration] = constraint?.duration ?? [4, 30]

  if (duration !== undefined && duration !== null && duration !== '') {
    const value = Number(duration)
    if (!Number.isFinite(value) || value < minDuration || value > maxDuration) {
      issues.push({
        field: 'duration',
        requested: duration,
        message: `时长 ${duration} 秒不合法：该模型支持 ${minDuration}~${maxDuration} 秒`,
        // 超上限取上限、低于下限取下限；非法数字退回下限，至少是一个能发出去的值。
        suggestion: value > maxDuration ? maxDuration : minDuration,
      })
    }
  }

  if (resolution !== undefined && resolution !== null && String(resolution).trim() !== '') {
    const requested = String(resolution).trim()
    const allowed = MODEL_RESOLUTIONS[model] ?? constraint?.resolutions ?? []
    if (allowed.length > 0 && !allowed.some(item => item.toUpperCase() === requested.toUpperCase())) {
      issues.push({
        field: 'resolution',
        requested,
        message: `清晰度 ${requested} 不合法：该模型支持 ${allowed.join(' / ')}`,
        suggestion: suggestResolution(providerId, requested, allowed),
      })
    }
  }

  if (ratio !== undefined && ratio !== null && String(ratio).trim() !== '') {
    const requested = String(ratio).trim()
    if (!COMMON_VIDEO_RATIOS.includes(requested)) {
      issues.push({
        field: 'ratio',
        requested,
        message: `比例 ${requested} 不合法：可选 ${COMMON_VIDEO_RATIOS.join(' / ')}`,
        suggestion: '16:9',
      })
    } else if (providerId === 'minimax' && requested === 'adaptive' && !hasImage) {
      // MiniMax 只有图生视频能自适应；文生视频给它 adaptive 会被上游拒。
      issues.push({
        field: 'ratio',
        requested,
        message: '比例 adaptive 不合法：MiniMax 文生视频（没有参考图）不能用 adaptive',
        suggestion: '16:9',
      })
    } else if (providerId === 'minimax' && requested !== 'adaptive' && hasImage) {
      // 反过来，MiniMax 图生视频只能自适应，给固定比例同样不行。
      issues.push({
        field: 'ratio',
        requested,
        message: `比例 ${requested} 不合法：MiniMax 图生视频（有参考图）只能用 adaptive`,
        suggestion: 'adaptive',
      })
    }
  }

  return issues
}

/**
 * 校验生图参数，返回 issues 数组。
 *
 * size 有三种写法，语义完全不同：具体像素（1024*1024）、宽高比（16:9）、档位（2K）。
 * 混着判会把 MiniMax 的「比例」当成非法档位，所以先按形状分流，再按服务商规则判。
 */
function validateImageArgs({ providerId, quality, size, count }) {
  const issues = []
  const tiers = IMAGE_TIERS[providerId] ?? ['1K', '2K', '4K']
  const label = providerLabel(providerId)
  const pixelRange = IMAGE_PIXEL_AREA[providerId]

  if (quality !== undefined && quality !== null && String(quality).trim() !== '') {
    const requested = String(quality).trim()
    if (!tiers.some(item => item.toUpperCase() === requested.toUpperCase())) {
      issues.push({
        field: 'quality',
        requested,
        message: `画质档位 ${requested} 不合法：${label}支持 ${tiers.join(' / ')}`,
        suggestion: nearestTier(requested, tiers),
      })
    }
  }

  if (size !== undefined && size !== null && String(size).trim() !== '') {
    const requested = String(size).trim()
    const pixels = PIXEL_SIZE_PATTERN.exec(requested)
    const ratio = RATIO_SIZE_PATTERN.exec(requested)
    if (pixels !== null) {
      const width = Number(pixels[1])
      const height = Number(pixels[2])
      const area = width * height
      if (pixelRange === undefined) {
        issues.push({
          field: 'size',
          requested,
          message: `尺寸 ${requested} 不合法：${label}只接受 ${tiers.join(' / ')} 档位`,
          suggestion: nearestTier('2K', tiers),
        })
      } else if (area < pixelRange[0] || area > pixelRange[1]) {
        issues.push({
          field: 'size',
          requested,
          message: `尺寸 ${requested} 不合法：像素面积需在 ${pixelRange[0]}~${pixelRange[1]} 之间`,
          suggestion: suggestPixelSize(width, height, pixelRange),
        })
      }
    } else if (ratio !== null) {
      const width = Number(ratio[1])
      const height = Number(ratio[2])
      if (providerId !== 'minimax') {
        issues.push({
          field: 'size',
          requested,
          message: `尺寸 ${requested} 不合法：${label} 不接受宽高比写法，请改用${pixelRange === undefined ? ` ${tiers.join(' / ')} 档位` : `具体像素（如 1024*1024）或 ${tiers.join(' / ')} 档位`}`,
          suggestion: pixelRange === undefined ? nearestTier('2K', tiers) : '1024*1024',
        })
      } else {
        // MiniMax 接受比例，但只限 1:3 ~ 3:1 之间。
        const value = height === 0 ? Number.POSITIVE_INFINITY : width / height
        if (!(value >= 1 / 3 && value <= 3)) {
          issues.push({
            field: 'size',
            requested,
            message: `尺寸 ${requested} 不合法：MiniMax 的宽高比需在 1:3 ~ 3:1 之间`,
            suggestion: '1:1',
          })
        }
      }
    } else if (!tiers.some(item => item.toUpperCase() === requested.toUpperCase())) {
      issues.push({
        field: 'size',
        requested,
        message: `尺寸 ${requested} 不合法：${label}支持 ${tiers.join(' / ')}`,
        suggestion: nearestTier(requested, tiers),
      })
    }
  }

  if (count !== undefined && count !== null && count !== '') {
    const value = Number(count)
    if (!Number.isFinite(value) || value < 1 || value > 4) {
      issues.push({
        field: 'count',
        requested: count,
        message: `张数 ${count} 不合法：三家都支持 1~4 张`,
        suggestion: value > 4 ? 4 : 1,
      })
    }
  }

  return issues
}

/** 校验语音合成参数，返回 issues 数组。三家只有语速这一项区间约束。 */
function validateTtsArgs({ speed }) {
  const issues = []
  const [minSpeed, maxSpeed] = TTS_SPEED_RANGE
  if (speed !== undefined && speed !== null && speed !== '') {
    const value = Number(speed)
    if (!Number.isFinite(value)) {
      issues.push({
        field: 'speed',
        requested: speed,
        message: `语速 ${speed} 不合法：支持 ${minSpeed}~${maxSpeed}`,
        suggestion: 1,
      })
    } else if (value < minSpeed || value > maxSpeed) {
      issues.push({
        field: 'speed',
        requested: speed,
        message: `语速 ${speed} 不合法：支持 ${minSpeed}~${maxSpeed}`,
        suggestion: value > maxSpeed ? maxSpeed : minSpeed,
      })
    }
  }
  return issues
}

export { validateVideoArgs, validateImageArgs, validateTtsArgs }

export function apply(ctx, _config) {
  /**
   * 密钥一律从 credential store 按引用解析，配置里只有引用名。
   * `credentials` 是可选的：没有它插件仍然加载，只是所有能力都显示未配置。
   */
  const credentials = () => ctx.get('credentials')

  // -------------------------------------------------------------------------
  // 存储位置
  //
  // 用户可以选择把产物存到哪儿。这份设置很小（就是一个目录路径），而且必须在
  // 「生成之前」就能读到，所以放在 DSH_HOME 下一个独立 JSON 里，而不是写进
  // cordis.patch.yml —— 后者是用户的配置文件，插件不该去改它。
  // -------------------------------------------------------------------------

  /** 设置文件路径：优先用宿主给的 home，退回 ~/.dsh。 */
  function settingsPath() {
    const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
    return join(home, SETTINGS_BASENAME)
  }

  /** writeSettings 的串行队列：保证读-改-写不会并发交错。 */
  let settingsChain = Promise.resolve()

  /** 读取设置；文件不存在或损坏都退回默认值，不让一次坏写入锁死整个插件。 */
  async function readSettings() {
    try {
      const text = await readFile(settingsPath(), 'utf8')
      const parsed = JSON.parse(text)
      const directory = typeof parsed?.directory === 'string' && parsed.directory.trim() !== ''
        ? parsed.directory.trim()
        : DEFAULT_MEDIA_DIR
      // 被关掉的模型用 "<provider>/<capability>/<id>" 记，缺失就是全开。
      const disabledModels = Array.isArray(parsed?.disabledModels)
        ? parsed.disabledModels.filter(entry => typeof entry === 'string')
        : []
      const customModels = Array.isArray(parsed?.customModels)
        ? parsed.customModels.filter(entry =>
          typeof entry === 'object' && entry !== null
          && typeof entry.provider === 'string' && typeof entry.capability === 'string'
          && typeof entry.id === 'string' && entry.id.trim() !== '')
          .map(entry => ({
            provider: entry.provider,
            capability: entry.capability,
            id: entry.id.trim(),
            label: typeof entry.label === 'string' && entry.label.trim() !== '' ? entry.label.trim() : entry.id.trim(),
            note: typeof entry.note === 'string' ? entry.note : '自定义',
          }))
        : []
      const rawDefaults = typeof parsed?.defaults === 'object' && parsed.defaults !== null ? parsed.defaults : {}
      const hasPerProviderAliyun = typeof rawDefaults.aliyun === 'object' && rawDefaults.aliyun !== null
      const rawAliyun = hasPerProviderAliyun ? rawDefaults.aliyun : rawDefaults
      const rawBytedance = typeof rawDefaults.bytedance === 'object' && rawDefaults.bytedance !== null ? rawDefaults.bytedance : {}
      const rawMinimax = typeof rawDefaults.minimax === 'object' && rawDefaults.minimax !== null ? rawDefaults.minimax : {}

      const ttsVoices = { ...DEFAULT_GENERATION.aliyun.ttsVoices }
      if (typeof rawAliyun.ttsVoices === 'object' && rawAliyun.ttsVoices !== null && !Array.isArray(rawAliyun.ttsVoices)) {
        for (const [modelId, voiceId] of Object.entries(rawAliyun.ttsVoices)) {
          if (typeof voiceId === 'string') ttsVoices[modelId] = voiceId.trim()
        }
      } else if (typeof rawAliyun.ttsVoice === 'string' && rawAliyun.ttsVoice.trim() !== '') {
        // 兼容迁移旧版单个 ttsVoice：自动落到与之兼容的模型下，其余模型保持各自出厂默认。
        const legacyVoice = rawAliyun.ttsVoice.trim()
        for (const modelId of Object.keys(ttsVoices)) {
          if (voiceCompatibleWithModel(legacyVoice, modelId)) {
            ttsVoices[modelId] = legacyVoice
          }
        }
      }

      const defaults = {
        aliyun: {
          imageQuality: PROVIDER_DEFAULT_OPTIONS.aliyun.imageQuality.includes(rawAliyun.imageQuality)
            ? rawAliyun.imageQuality
            : DEFAULT_GENERATION.aliyun.imageQuality,
          videoResolution: PROVIDER_DEFAULT_OPTIONS.aliyun.videoResolution.includes(rawAliyun.videoResolution)
            ? rawAliyun.videoResolution
            : DEFAULT_GENERATION.aliyun.videoResolution,
          ttsVoices,
        },
        bytedance: {
          imageQuality: PROVIDER_DEFAULT_OPTIONS.bytedance.imageQuality.includes(rawBytedance.imageQuality)
            ? rawBytedance.imageQuality
            : DEFAULT_GENERATION.bytedance.imageQuality,
          videoResolution: PROVIDER_DEFAULT_OPTIONS.bytedance.videoResolution.includes(rawBytedance.videoResolution)
            ? rawBytedance.videoResolution
            : DEFAULT_GENERATION.bytedance.videoResolution,
          // 旧版字节的默认音色是文本框，没填就写入裸空串 ""——那并不代表用户想留空，
          // 而是当时没有官方音色目录可选。这种遗留空串升级为新的出厂默认音色；
          // 用户在新版下拉框里主动选「留空」会存成 PROVIDER_CHOICE 哨兵，原样保留。
          // 必须先 trim 再判空：旧文本框存下的纯空白（" " / "\t"）trim 后也是空，
          // 若按 === '' 判会漏掉它，最终存回一个空串，正好是这次迁移要消灭的状态。
          ttsVoice: typeof rawBytedance.ttsVoice !== 'string' || rawBytedance.ttsVoice.trim() === ''
            ? DEFAULT_GENERATION.bytedance.ttsVoice
            : rawBytedance.ttsVoice.trim(),
        },
        minimax: {
          imageAspectRatio: PROVIDER_DEFAULT_OPTIONS.minimax.imageAspectRatio.includes(rawMinimax.imageAspectRatio)
            ? rawMinimax.imageAspectRatio
            : DEFAULT_GENERATION.minimax.imageAspectRatio,
          imageQuality: PROVIDER_DEFAULT_OPTIONS.minimax.imageQuality.includes(rawMinimax.imageQuality)
            ? rawMinimax.imageQuality
            : DEFAULT_GENERATION.minimax.imageQuality,
          videoResolution: PROVIDER_DEFAULT_OPTIONS.minimax.videoResolution.includes(rawMinimax.videoResolution)
            ? rawMinimax.videoResolution
            : DEFAULT_GENERATION.minimax.videoResolution,
          // 旧版文本框留下的裸空串 "" 升级为出厂默认音色；主动留空在新版下拉框里会存成 PROVIDER_CHOICE。
          // 同样先 trim 再判空，纯空白也算遗留空串。
          ttsVoice: typeof rawMinimax.ttsVoice !== 'string' || rawMinimax.ttsVoice.trim() === ''
            ? DEFAULT_GENERATION.minimax.ttsVoice
            : rawMinimax.ttsVoice.trim(),
        },
      }
      return { directory, disabledModels, customModels, defaults }
    } catch {
      return { directory: DEFAULT_MEDIA_DIR, disabledModels: [], customModels: [], defaults: defaultGenerationClone() }
    }
  }

  /**
   * 写设置。
   *
   * 只覆盖调用方明确给出的字段：改存储目录不该顺手把模型开关清空，反之亦然。
   * 目录会先解析成绝对路径并试写一次，避免存一个下次启动落不到这儿的相对路径。
   */
  async function writeSettings(patch) {
    // 读-改-写必须串行：设置页连续勾两个模型时，两个请求若同时读到同一份 disabledModels，
    // 后写的会把先写的覆盖掉，表现为「勾了但没生效」。这里把每次写入挂到同一条链上。
    const run = async () => {
      const current = await readSettings()
      const next = { ...current, ...patch }

      if (patch.defaults !== undefined) {
        const nextAliyun = { ...current.defaults.aliyun, ...(patch.defaults.aliyun ?? {}) }
        if (patch.defaults.aliyun?.ttsVoices !== undefined) {
          nextAliyun.ttsVoices = {
            ...current.defaults.aliyun.ttsVoices,
            ...patch.defaults.aliyun.ttsVoices,
          }
        }
        next.defaults = {
          aliyun: nextAliyun,
          bytedance: { ...current.defaults.bytedance, ...(patch.defaults.bytedance ?? {}) },
          minimax: { ...current.defaults.minimax, ...(patch.defaults.minimax ?? {}) },
        }
      }

      if (patch.directory !== undefined) {
        next.directory = patch.directory.trim() === ''
          ? DEFAULT_MEDIA_DIR
          : resolvePath(patch.directory.trim())
        await mkdir(next.directory, { recursive: true })
        // 试写一次，确认这个目录真的可写 —— 否则要在生成完才失败，白花钱。
        const probe = join(next.directory, `.dsh-media-studio-probe-${Date.now()}`)
        await writeFile(probe, '')
        await unlink(probe).catch(() => undefined)
      }

      await writeFile(settingsPath(), JSON.stringify({
        directory: next.directory,
        disabledModels: next.disabledModels,
        customModels: next.customModels,
        defaults: next.defaults,
      }, null, 2), 'utf8')
      return next
    }

    // 链上任何一次失败都不能卡死后面的写入：先 catch 掉再继续排队，调用方仍能拿到自己这次的错误。
    const result = settingsChain.then(run, run)
    settingsChain = result.catch(() => undefined)
    return result
  }

  /** 一个模型在设置里的唯一键。 */
  function modelKey(provider, capability, id) {
    return `${provider}/${capability}/${id}`
  }

  /**
   * 生效的模型目录 = 内置目录 + 自定义模型 − 被关掉的。
   *
   * 工具选模型、设置页展示都读这一份，所以「关掉」在任何入口都立刻生效，
   * 不会出现「设置里关了但 Agent 还在用」。
   */
  async function effectiveCatalog() {
    const { disabledModels, customModels } = await readSettings()
    const disabled = new Set(disabledModels)
    const out = {}
    for (const [providerId, byCapability] of Object.entries(MODEL_CATALOG)) {
      out[providerId] = {}
      for (const [capability, builtin] of Object.entries(byCapability)) {
        const custom = customModels
          .filter(entry => entry.provider === providerId && entry.capability === capability)
          .map(entry => ({ id: entry.id, label: entry.label, note: entry.note, custom: true }))
        const merged = [
          ...builtin.map(entry => ({ ...entry, custom: false })),
          // 自定义模型不能顶掉同 id 的内置项，否则「开关」会指向两个不同条目。
          ...custom.filter(entry => !builtin.some(built => built.id === entry.id)),
        ]
        out[providerId][capability] = merged
          .filter(entry => !disabled.has(modelKey(providerId, capability, entry.id)))
          .map(entry => ({ ...entry, enabled: true }))
      }
    }
    return out
  }

  /**
   * 查某个模型属于哪个服务商（含自定义模型）。
   * 用于「用户只给了模型名、没指定服务商」的情况。
   */
  async function findModelProvider(modelId) {
    const catalog = await effectiveCatalog()
    for (const [providerId, byCapability] of Object.entries(catalog)) {
      for (const list of Object.values(byCapability)) {
        if (list.some(entry => entry.id === modelId)) return providerId
      }
    }
    return undefined
  }

  /** 按「自己的引用 → 本机已有同类引用」的顺序解析，并记下来源。 */
  async function resolveKeys() {
    const store = credentials()
    const values = {}
    const sources = {}
    if (store === undefined) return { values, sources }
    for (const [field, ref] of Object.entries(KEY_REFS)) {
      const candidates = [ref, ...(KEY_ALIASES[field] ?? [])]
      for (const candidate of candidates) {
        const hit = await store.resolve(candidate).catch(() => undefined)
        if (hit !== undefined && hit !== null && typeof hit.value === 'string' && hit.value !== '') {
          values[field] = hit.value
          sources[field] = { ref: candidate, own: candidate === ref }
          break
        }
      }
    }
    return { values, sources }
  }

  /** 设置页需要的配置状态。绝不回传值。 */
  async function status() {
    const { values, sources } = await resolveKeys()
    const rows = PROVIDER_ORDER.map(id => {
      const provider = providers[id]
      return {
        id,
        label: provider.label,
        capabilities: provider.capabilities,
        configured: provider.configured(values),
        keyFields: provider.keyIds.map(field => ({
          field,
          ref: KEY_REFS[field],
          present: Boolean(values[field]),
          source: sources[field]?.ref,
          borrowed: sources[field] !== undefined && sources[field].own === false,
        })),
      }
    })
    const settings = await readSettings()
    return {
      providers: rows,
      matrix: capabilityMatrix(),
      // 只回「生效中」的模型：被关掉的不出现，自定义的带 custom 标记。
      models: await effectiveCatalog(),
      // 内置全量也让设置页拿到，好把「被关掉的」也列出来并给重新打开的开关。
      builtinModels: MODEL_CATALOG,
      disabledModels: settings.disabledModels,
      customModels: settings.customModels,
      // 对外只给「真正会发给上游的音色」：留空的哨兵在这里归一成空串，不泄漏到页面。
      defaults: {
        ...settings.defaults,
        bytedance: { ...settings.defaults.bytedance, ttsVoice: effectiveSpeaker(settings.defaults.bytedance?.ttsVoice) },
        minimax: { ...settings.defaults.minimax, ttsVoice: effectiveSpeaker(settings.defaults.minimax?.ttsVoice) },
      },
      systemVoices: ALIYUN_SYSTEM_VOICES,
      bytedanceSystemVoices: BYTEDANCE_SYSTEM_VOICES,
      minimaxSystemVoices: MINIMAX_SYSTEM_VOICES,
      storage: { directory: settings.directory },
      defaultStorage: DEFAULT_MEDIA_DIR,
      credentialsAvailable: credentials() !== undefined,
    }
  }

  function capabilityLabel(capability) {
    return { image: '生图', video: '生视频', tts: '语音合成', voiceClone: '语音复刻' }[capability] ?? capability
  }

  /**
   * 让用户挑模型。
   *
   * 生成是花钱的操作，而且各家的模型差异很大（画质、速度、单价、参数格式），
   * 所以「用哪个模型」这件事必须由用户决定，不能由 Agent 猜一个默认值就扣费。
   * 这里用宿主自己的 userQuestions 服务弹一个真正的选择框，而不是回一段文字让
   * Agent 转述 —— 那样用户还得再打字，选择项也不会有按钮。
   *
   * 用户没点名服务商时，providerIds 是「所有配好这项能力 Key 的服务商」：三家的模型
   * 汇总到同一个弹框里按服务商分组，让服务商本身也成为可选项，而不是替用户默认第一家。
   * 点名了服务商时 providerIds 只有一家，行为与以前一致。
   *
   * 拿不到 userQuestions（或调用方不是 live root agent，比如子智能体）时返回
   * undefined，由调用方退回「列出候选、让 Agent 用默认值」的路径。
   */
  async function askModel(capability, providerIds, exec) {
    const questions = ctx.get('userQuestions')
    const agent = exec?.agent
    if (questions === undefined || agent === undefined) return undefined

    // 只列「生效中」的模型：用户在设置里关掉的，不该出现在选择框里。
    const catalog = await effectiveCatalog()
    const wanted = Array.isArray(providerIds) ? providerIds : [providerIds]
    const single = wanted.length === 1
    const entries = []
    for (const id of wanted) {
      for (const entry of (catalog[id]?.[capability] ?? []).filter(item => item.id !== '')) {
        entries.push({ ...entry, providerId: id })
      }
    }
    if (entries.length === 0) return undefined

    // 单服务商时保持原来的紧凑写法；跨服务商时在标签里带上服务商名，用户才知道自己在选哪一家。
    const options = entries.map(entry => ({
      label: single
        ? `${entry.label}（${entry.id}）`
        : `${providers[entry.providerId].label} · ${entry.label}（${entry.id}）`,
      description: entry.note ?? '',
    }))
    const allOptionMeta = {
      image: { label: '全部模型各生成一张（__all__）', desc: n => `同时用以上 ${n} 个模型各生成 1 张图对比效果` },
      video: { label: '全部模型各生成一段（__all__）', desc: n => `同时用以上 ${n} 个模型各生成 1 段视频对比效果` },
      tts: { label: '全部模型各合成一条（__all__）', desc: n => `同时用以上 ${n} 个模型各合成 1 条语音对比效果` },
    }[capability]
    // 跨服务商时上限放宽到 12：三家汇总后模型数通常在 2~10 之间，仍属于用户能一眼看完的范围。
    if (allOptionMeta !== undefined && options.length >= 2 && options.length <= (single ? 4 : 12)) {
      options.push({
        label: allOptionMeta.label,
        description: allOptionMeta.desc(options.length),
      })
    }

    const header = single
      ? `选模型 · ${providers[wanted[0]].label}`
      : `选模型 · ${wanted.map(id => providers[id].label).join(' / ')}`

    try {
      const answer = await questions.ask({
        agent,
        signal: exec.signal,
        questions: [{
          id: 'model',
          header,
          question: `用哪个模型做${capabilityLabel(capability)}？`,
          options,
        }],
      })
      const picked = answer?.answers?.find(item => item.id === 'model')
      // custom 是用户自己敲的内容（可能是模型 ID，也可能是自然语言补充要求），优先级高于按钮选择。
      const custom = (picked?.custom ?? '').trim()
      const selected = (picked?.selected?.[0] ?? '').trim()
      const raw = custom !== '' ? custom : selected
      if (raw === '') return undefined
      // 按钮的 label 里带着 (model-id)，把它抠出来；用户直接敲 id 也能用。
      const bracketed = /[（(]([^）)]+)[）)]\s*$/.exec(raw)
      const value = bracketed !== null ? bracketed[1].trim() : raw
      // 从被选中的那条反查服务商，避免「模型属于 A 家、服务商却是 B 家」。
      // 手打 ID 也要反查：跨服务商弹框里敲一个合法 ID 却不反查，会让 resolveModel 拿到
      // providerId=undefined，最后报「模型被关掉了」——而它其实好好开着。
      const hit = entries.find(entry => entry.id === value)
      return {
        value,
        raw,
        fromCustom: custom !== '',
        providerId: hit?.providerId,
      }
    } catch (error) {
      // 用户取消、超时、或没有应答者 —— 不阻断，交给调用方用默认模型。
      ctx.logger?.debug?.(`media-studio: 模型选择未完成（${error instanceof Error ? error.message : String(error)}）`)
      return undefined
    }
  }

  /**
   * 参数不合法时弹窗，让用户决定「按建议值继续」还是「取消」。
   *
   * 改成弹窗而不是静默夹取，是因为夹取会在用户不知情的情况下花钱：他要 3 秒、拿到 4 秒，
   * 差额是扣费的。所以这里只在用户明确点了「按建议值继续」时才返回 'adjust'；
   * 拿不到 userQuestions / exec.agent（子智能体场景）也返回 'cancel' —— 静默继续就是花钱。
   */
  async function confirmAdjustments(issues, exec) {
    const questions = ctx.get('userQuestions')
    const agent = exec?.agent
    if (questions === undefined || agent === undefined) return 'cancel'
    if (!Array.isArray(issues) || issues.length === 0) return 'adjust'

    // description 里写清每个字段「原值 → 建议值」，用户才知道自己到底同意了什么。
    const detail = uniqueIssues(issues)
      .map(issue => `${FIELD_LABELS[issue.field] ?? issue.field}：${issue.requested} → ${issue.suggestion}`)
      .join('；')

    try {
      const answer = await questions.ask({
        agent,
        signal: exec.signal,
        questions: [{
          id: 'adjust',
          header: '参数需要调整',
          question: `${issues.map(issue => issue.message).join('\n')}\n是否按建议值继续生成？`,
          options: [
            { label: '按建议值继续', description: detail },
            { label: '取消，本次不生成', description: '不会扣费' },
          ],
        }],
      })
      const picked = answer?.answers?.find(item => item.id === 'adjust')
      const selected = (picked?.selected?.[0] ?? '').trim()
      return selected === '按建议值继续' ? 'adjust' : 'cancel'
    } catch (error) {
      // 用户取消、超时、没有应答者 —— 一律当取消：宁可这次不生成，也不能替用户花钱。
      ctx.logger?.debug?.(`media-studio: 参数确认未完成（${error instanceof Error ? error.message : String(error)}）`)
      return 'cancel'
    }
  }

  /**
   * 把设置页保存的「服务商默认音色」翻译成真正要发给上游的 speaker。
   *
   * 字节的「留空」存的是 PROVIDER_CHOICE 哨兵，绝不能原样发给火山；这里统一归一成空串，
   * 表示不传 speaker、由服务商自己兜底。阿里走的是按模型的 ttsVoices，不经过这里。
   */
  function effectiveSpeaker(savedVoice) {
    const value = (savedVoice ?? '').trim()
    return value === PROVIDER_CHOICE ? '' : value
  }

  /**
   * 判断一个阿里音色 ID 是否能用于指定 TTS 模型：
   * - CosyVoice v3 系统音色严格按官方 models 列表匹配（v3-plus 仅支持 longanyang / longanhuan）；
   * - cosyvoice-v3.5 不支持任何系统音色，且复刻音色的模型前缀必须与当前模型一致。
   */
  function voiceCompatibleWithModel(voiceId, model) {
    if (!voiceId) return false
    const sys = ALIYUN_SYSTEM_VOICES.find(v => v.id === voiceId)
    if (sys !== undefined) {
      return Array.isArray(sys.models) && sys.models.includes(model)
    }
    if (voiceId.startsWith('cosyvoice-v3.5-') && !voiceId.startsWith(`${model}-`)) return false
    if (voiceId.startsWith('cosyvoice-v3-') && !voiceId.startsWith(`${model}-`)) return false
    return true
  }

  /**
   * 让用户挑一个音色。
   *
   * - cosyvoice-v3-flash：列出 60 个普通话系统音色 + 账号下匹配该模型的复刻音色；
   * - cosyvoice-v3-plus：列出官方支持的 2 个系统音色 + 账号下匹配该模型的复刻音色；
   * - cosyvoice-v3.5-*：不支持系统音色，只列账号下匹配该模型的复刻/设计音色。
   * 字节 / MiniMax 没有可列的接口，voice 仍由调用方（Agent）按用户原话填。
   */
  async function askVoice(providerId, model, exec) {
    if (providerId !== 'aliyun') return undefined
    const questions = ctx.get('userQuestions')
    const agent = exec?.agent
    if (questions === undefined || agent === undefined) return undefined

    const options = []
    for (const v of ALIYUN_SYSTEM_VOICES.filter(item => Array.isArray(item.models) && item.models.includes(model))) {
      options.push({ label: `${v.label}（${v.id}）`, description: `系统音色 · ${v.scene}` })
    }

    const { values } = await resolveKeys()
    try {
      const cloned = await providers.aliyun.listVoices(values, model)
      for (const voice of cloned) {
        options.push({
          label: voice.id,
          description: `复刻音色 · ${voice.status === 'OK' ? '可用' : voice.status || '状态未知'} · 创建于 ${voice.createdAt || '—'}`,
        })
      }
    } catch (error) {
      ctx.logger?.debug?.(`media-studio: 拉音色列表失败（${error instanceof Error ? error.message : String(error)}）`)
    }

    if (options.length === 0) return undefined

    try {
      const answer = await questions.ask({
        agent,
        signal: exec.signal,
        questions: [{
          id: 'voice',
          header: '选音色 · 阿里',
          question: `用哪个音色来念？（适用于 \`${model}\`）`,
          options,
        }],
      })
      const picked = answer?.answers?.find(item => item.id === 'voice')
      const custom = (picked?.custom ?? '').trim()
      const selected = (picked?.selected?.[0] ?? '').trim()
      const raw = custom !== '' ? custom : selected
      if (raw === '') return undefined
      const bracketed = /[（(]([^）)]+)[）)]\s*$/.exec(raw)
      const value = bracketed !== null ? bracketed[1].trim() : raw
      if (custom !== '' && !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)) {
        return { userInstruction: custom }
      }
      return { voice: value }
    } catch (error) {
      ctx.logger?.debug?.(`media-studio: 音色选择未完成（${error instanceof Error ? error.message : String(error)}）`)
      return undefined
    }
  }

  /** 把用户在选择框里填写的自然语言补充要求转交回 Agent，避免当成非法 ID 报错。 */
  function modelFollowUp(capability, providerId, userInstruction, availableModels) {
    const list = (availableModels ?? []).map(entry => `${entry.label}（${entry.id}）`).join('、')
    return {
      needsFollowUp: true,
      userInstruction,
      summary: `用户在模型选择框里补充了要求：「${userInstruction}」（并非单个模型 ID，本次尚未生成）。`,
      hint: [
        `当前 ${providers[providerId].label} 可用的${capabilityLabel(capability)}模型：${list}。`,
        '请直接按用户的补充要求重新调用本工具（如「两个模型各生成一张」就分别指定 model 参数各调用一次；需要换服务商或改参数时按要求传参），不要再向用户重复确认。',
      ].join('\n'),
    }
  }

  /**
   * 列出「所有配好这项能力 Key 的服务商」，按 PROVIDER_ORDER 排序。
   *
   * 没点名服务商时用它来决定弹框里汇总哪几家的模型；一家都没配时抛出可操作的提示，
   * 而不是让上游回一个 401。
   */
  async function readyProviders(capability) {
    const { values } = await resolveKeys()
    const ready = PROVIDER_ORDER
      .map(id => providers[id])
      .filter(provider => provider.capabilities.includes(capability) && provider.configured(values)[capability] === true)
    if (ready.length === 0) throw new ProviderError('media-studio', missingKeyHint(capability))
    return ready.map(provider => provider.id)
  }

  /**
   * 决定这次到底用哪个模型。
   *
   * 三种来源，优先级从高到低：调用方显式传的 model > 用户在弹框里选的 > 该能力
   * 的默认模型。前两者都会先反查服务商，避免出现「模型属于 A 家、服务商却是 B 家」。
   *
   * 用户没点名服务商时，弹框会把所有配好 Key 的服务商的模型汇总在一起；
   * 选中哪家的模型，服务商就跟着定下来。
   */
  async function resolveModel({ capability, provider: requestedProvider, model, exec }) {
    // 用户给了模型但没给服务商：按模型反查服务商（含自定义模型）。
    const inferred = model === undefined || model === '' ? undefined : await findModelProvider(model)
    const providerId = requestedProvider !== undefined && requestedProvider !== ''
      ? requestedProvider
      : inferred

    // 没指定服务商：弹框候选来自所有就绪的服务商；指定了就只看这一家。
    const candidates = providerId !== undefined ? [providerId] : await readyProviders(capability)
    const catalog = await effectiveCatalog()
    // 单服务商路径仍用这个扁平列表做校验与默认值。
    const allowed = providerId !== undefined ? (catalog[providerId]?.[capability] ?? []) : []

    if (model !== undefined && model !== '') {
      // 关掉的模型不允许「按名字」绕过 —— 否则设置里的开关形同虚设。
      if (providerId === undefined) {
        // 反查不到服务商：模型不存在，或已被用户在设置里关掉（关掉的模型不在生效目录里）。
        // 这里绝不能读 providers[providerId].label —— providerId 是 undefined，会直接 TypeError，
        // 用户看到的是一句崩溃堆栈而不是下面这句能照着做的提示。
        const available = candidates
          .flatMap(id => (catalog[id]?.[capability] ?? []).map(entry => `${providers[id].label} · ${entry.label}（${entry.id}）`))
          .join('、')
        throw new ProviderError(
          'media-studio',
          `模型 \`${model}\` 不存在，或已在设置的「多媒体生成」里被关掉。`
          + (available === '' ? `当前没有任何可用的${capabilityLabel(capability)}模型，请先去设置里打开至少一个。` : `当前可用：${available}。`),
        )
      }
      if (!allowed.some(entry => entry.id === model)) {
        throw new ProviderError(
          providerId,
          `模型 \`${model}\` 在设置里被关掉了，或不属于 ${providers[providerId].label} 的${capabilityLabel(capability)}。请到设置的「多媒体生成」里打开它，或换一个模型。`,
        )
      }
      return { providerId, model }
    }

    const asked = await askModel(capability, candidates, exec)
    if (asked !== undefined) {
      // 用户点了某个按钮选项：服务商以被选中那条为准（跨服务商弹框时尤为关键）。
      const chosenProvider = asked.providerId ?? providerId
      const chosenAllowed = chosenProvider !== undefined ? (catalog[chosenProvider]?.[capability] ?? []) : []
      const chosenLabel = chosenProvider !== undefined ? providers[chosenProvider].label : ''

      if (asked.value === '__all__' && ['image', 'video', 'tts'].includes(capability)) {
        // 跨服务商：每家取它在该能力下的全部启用模型；单服务商：就是它自己的全部启用模型。
        if (chosenProvider === undefined) {
          const plan = candidates.map(id => ({
            providerId: id,
            models: (catalog[id]?.[capability] ?? []).map(entry => entry.id),
          })).filter(item => item.models.length > 0)
          if (plan.length > 0) return { providerId: plan[0].providerId, model: plan[0].models[0], plan }
        } else if (chosenAllowed.length > 0) {
          return { providerId: chosenProvider, model: chosenAllowed[0].id, models: chosenAllowed.map(entry => entry.id) }
        }
      }
      const matched = chosenAllowed.find(entry => entry.id === asked.value || entry.label === asked.raw)
      if (matched !== undefined) {
        return { providerId: chosenProvider, model: matched.id }
      }
      // 用户在自定义输入框里写了自然语言（含中文或空格，不是模型 ID）时，交给 Agent 理解并重调。
      if (asked.fromCustom && !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(asked.raw)) {
        const pool = chosenProvider === undefined
          ? candidates.flatMap(id => (catalog[id]?.[capability] ?? []).map(entry => ({ ...entry, providerId: id })))
          : chosenAllowed
        return {
          providerId: chosenProvider ?? candidates[0],
          userInstruction: asked.raw,
          availableModels: pool,
        }
      }
      throw new ProviderError(
        chosenProvider ?? candidates[0],
        `模型 \`${asked.value}\` 在设置里被关掉了，或不属于 ${chosenLabel || '当前可用服务商'} 的${capabilityLabel(capability)}。请到设置的「多媒体生成」里打开它，或换一个模型。`,
      )
    }

    // 没拿到选择（取消 / 无交互通道）：回退到默认模型，但绝不静默挑一个被关掉的。
    if (providerId === undefined) {
      // 跨服务商：按 PROVIDER_ORDER 取第一家在该能力下还有启用模型的。
      const fallback = candidates.find(id => (catalog[id]?.[capability] ?? []).length > 0)
      if (fallback === undefined) {
        throw new ProviderError(
          candidates[0],
          `${providers[candidates[0]].label} 的${capabilityLabel(capability)}模型在设置里全被关掉了。请先去打开至少一个。`,
        )
      }
      return { providerId: fallback, model: catalog[fallback][capability][0].id }
    }
    if (allowed.length === 0) {
      throw new ProviderError(
        providerId,
        `${providers[providerId].label} 的${capabilityLabel(capability)}模型在设置里全被关掉了。请先去打开至少一个。`,
      )
    }
    return { providerId, model: allowed[0].id }
  }

  /**
   * 把 resolveModel 的结果展开成「要跑的目标列表」，每个目标自带服务商、密钥和默认参数。
   *
   * 三种形态统一到这里，执行层就不用再关心是单模型、单服务商多模型，还是跨服务商多模型：
   *   - 单模型：[{ providerId, model }]
   *   - 单服务商多模型（models）：该服务商下每个模型一个目标
   *   - 跨服务商多模型（plan）：每家服务商下每个模型一个目标
   *
   * 并发安全：同一服务商的密钥只解析一次，按 providerId 复用。
   */
  async function expandTargets(resolved, capability) {
    const groups = Array.isArray(resolved.plan) && resolved.plan.length > 0
      ? resolved.plan
      : [{
        providerId: resolved.providerId,
        models: Array.isArray(resolved.models) && resolved.models.length > 0 ? resolved.models : [resolved.model],
      }]
    const { defaults } = await readSettings()
    const keysCache = new Map()
    const targets = []
    for (const group of groups) {
      if (group.providerId === undefined) continue
      if (!keysCache.has(group.providerId)) {
        keysCache.set(group.providerId, await pickProvider(capability, group.providerId))
      }
      const { provider, keys } = keysCache.get(group.providerId)
      const providerDefaults = defaults[provider.id] ?? {}
      for (const model of group.models) {
        targets.push({ providerId: group.providerId, provider, keys, providerDefaults, model })
      }
    }
    return targets
  }

  /**
   * 解析出「这个服务商做这件事」的适配器。
   *
   * 没指定服务商时，挑第一个真的配了这项能力的；一个都没有就给出可操作的提示，
   * 而不是让上游回一个 401。
   */
  async function pickProvider(capability, requested) {
    const { values } = await resolveKeys()
    if (requested !== undefined && requested !== '') {
      const provider = providers[requested]
      if (provider === undefined) {
        throw new ProviderError(requested, `未知的服务商：${requested}。可用：${PROVIDER_ORDER.join('、')}`)
      }
      if (!provider.capabilities.includes(capability)) {
        throw new ProviderError(requested, `${provider.label} 不支持${capabilityLabel(capability)}`)
      }
      if (provider.configured(values)[capability] !== true) {
        throw new ProviderError(requested, `${provider.label} 还没有配好做${capabilityLabel(capability)}要用的 Key。`)
      }
      return { provider, keys: values }
    }
    for (const id of PROVIDER_ORDER) {
      const provider = providers[id]
      if (provider.capabilities.includes(capability) && provider.configured(values)[capability] === true) {
        return { provider, keys: values }
      }
    }
    throw new ProviderError('media-studio', missingKeyHint(capability))
  }

  // -------------------------------------------------------------------------
  // 设置页路由
  // -------------------------------------------------------------------------

  ctx.effect(() => {
    const disposers = []

    const route = (path, method, run) => {
      disposers.push(ctx.webServer.register({
        kind: 'prefix',
        path,
        handler: async (req, res) => {
          if (req.method !== method) {
            send(res, 405, { error: 'method not allowed' })
            return
          }
          const untrusted = trusted(req)
          if (untrusted !== undefined) {
            await logReject(req, untrusted)
            send(res, 403, { error: untrusted })
            return
          }
          try {
            await run(req, res)
          } catch (error) {
            if (error instanceof SyntaxError) send(res, 400, { error: '请求体不是合法 JSON' })
            else if (error?.code === 'too-large') send(res, 413, { error: '请求体过大' })
            else if (error instanceof ProviderError) {
              send(res, error.status >= 400 && error.status < 600 ? 502 : 400, {
                error: error.message,
                provider: error.provider,
                detail: error.detail,
              })
            } else send(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
        },
      }))
    }

    // 一次请求把「谁配了什么」全部说清。
    route(`${API_PREFIX}/status`, 'GET', async (_req, res) => {
      send(res, 200, await status(), { private: true })
    })

    // 保存 / 清除密钥。值只进 credential store，配置文件永远不出现它。
    route(`${API_PREFIX}/keys`, 'POST', async (req, res) => {
      const body = await readJson(req)
      const store = credentials()
      if (store === undefined) {
        send(res, 503, { error: '当前 profile 没有可用的凭证存储，无法保存密钥' })
        return
      }
      const field = String(body.field ?? '')
      const ref = KEY_REFS[field]
      if (ref === undefined) {
        send(res, 400, { error: `未知的密钥字段：${field}` })
        return
      }
      const value = typeof body.value === 'string' ? body.value.trim() : ''
      if (value === '') await store.unset(ref)
      else await store.set(ref, value)
      send(res, 200, await status(), { private: true })
    })

    // 保存存储目录。空字符串表示恢复默认（系统临时目录）。
    route(`${API_PREFIX}/storage`, 'POST', async (req, res) => {
      const body = await readJson(req)
      const directory = typeof body.directory === 'string' ? body.directory : ''
      try {
        await writeSettings({ directory })
      } catch (error) {
        send(res, 400, {
          error: `这个目录不能用：${error instanceof Error ? error.message : String(error)}`,
        })
        return
      }
      send(res, 200, await status(), { private: true })
    })

    // 按服务商保存生成参数默认值。只更新传入的字段。
    route(`${API_PREFIX}/defaults`, 'POST', async (req, res) => {
      const body = await readJson(req)
      const providerId = String(body.provider ?? '')
      const allowed = PROVIDER_DEFAULT_OPTIONS[providerId]
      if (allowed === undefined) {
        send(res, 400, { error: `未知的服务商：${providerId}（可用：${PROVIDER_ORDER.join(' / ')}）` })
        return
      }
      const patch = {}
      if (body.imageQuality !== undefined) {
        if (!Array.isArray(allowed.imageQuality) || typeof body.imageQuality !== 'string' || !allowed.imageQuality.includes(body.imageQuality)) {
          send(res, 400, { error: `该服务商不支持此生图质量${allowed.imageQuality ? `（可选 ${allowed.imageQuality.join(' / ')}）` : ''}` })
          return
        }
        patch.imageQuality = body.imageQuality
      }
      if (body.imageAspectRatio !== undefined) {
        if (!Array.isArray(allowed.imageAspectRatio) || typeof body.imageAspectRatio !== 'string' || !allowed.imageAspectRatio.includes(body.imageAspectRatio)) {
          send(res, 400, { error: `该服务商不支持此画面比例${allowed.imageAspectRatio ? `（可选 ${allowed.imageAspectRatio.join(' / ')}）` : ''}` })
          return
        }
        patch.imageAspectRatio = body.imageAspectRatio
      }
      if (body.videoResolution !== undefined) {
        if (!Array.isArray(allowed.videoResolution) || typeof body.videoResolution !== 'string' || !allowed.videoResolution.includes(body.videoResolution)) {
          send(res, 400, { error: `该服务商不支持此视频清晰度（可选 ${allowed.videoResolution.join(' / ')}）` })
          return
        }
        patch.videoResolution = body.videoResolution
      }
      if (body.ttsVoices !== undefined) {
        if (providerId !== 'aliyun' || typeof body.ttsVoices !== 'object' || body.ttsVoices === null || Array.isArray(body.ttsVoices)) {
          send(res, 400, { error: 'ttsVoices 仅支持阿里且必须是「模型 ID → 音色 ID」对象' })
          return
        }
        const voicesPatch = {}
        for (const [modelId, rawVoice] of Object.entries(body.ttsVoices)) {
          if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(modelId)) {
            send(res, 400, { error: `无效的模型 ID：${modelId}` })
            return
          }
          if (typeof rawVoice !== 'string') {
            send(res, 400, { error: '音色 ID 必须是字符串' })
            return
          }
          const value = rawVoice.trim()
          if (value.length > 256 || /[\u0000-\u001F\u007F]/.test(value)) {
            send(res, 400, { error: '音色 ID 长度不能超过 256 且不能包含控制字符或换行' })
            return
          }
          voicesPatch[modelId] = value
        }
        if (Object.keys(voicesPatch).length > 0) patch.ttsVoices = voicesPatch
      }
      if (body.ttsVoice !== undefined) {
        if (typeof body.ttsVoice !== 'string') {
          send(res, 400, { error: '音色 ID 必须是字符串' })
          return
        }
        const value = body.ttsVoice.trim()
        // MiniMax 的官方音色 ID 本身带空格（如 "Chinese (Mandarin)_Warm_Bestie"），不能按空白拒；
        // 只需挡住控制字符与换行，避免把换行注入进配置文件。
        const hasControl = /[\u0000-\u001F\u007F]/.test(value)
        if (value.length > 256 || hasControl) {
          send(res, 400, { error: '音色 ID 长度不能超过 256 且不能包含控制字符或换行' })
          return
        }
        if (providerId === 'aliyun') {
          const targetModel = typeof body.model === 'string' && body.model.trim() !== '' ? body.model.trim() : 'cosyvoice-v3-flash'
          patch.ttsVoices = { ...(patch.ttsVoices ?? {}), [targetModel]: value }
        } else if (providerId === 'bytedance' || providerId === 'minimax') {
          // 下拉框选「留空」是用户的明确决定，存成哨兵，以免被 readSettings 当成旧版遗留空串升级掉。
          patch.ttsVoice = value === '' ? PROVIDER_CHOICE : value
        } else {
          patch.ttsVoice = value
        }
      }
      if (Object.keys(patch).length === 0) {
        send(res, 400, { error: '至少需要提供一个默认项' })
        return
      }
      await writeSettings({ defaults: { [providerId]: patch } })
      send(res, 200, await status(), { private: true })
    })

    // 列出阿里账号下可用的 CosyVoice 音色，供设置页「默认音色」下拉框选用。
    route(`${API_PREFIX}/voices`, 'GET', async (_req, res) => {
      const { values } = await resolveKeys()
      if (providers.aliyun.configured(values).tts !== true) {
        send(res, 200, { configured: false, voices: [] }, { private: true })
        return
      }
      const voices = await providers.aliyun.listVoices(values)
      send(res, 200, { configured: true, voices }, { private: true })
    })

    /**
     * 开关一个模型。
     *
     * 关掉 = 记进 disabledModels；重新打开 = 从里面移除。自定义模型被关掉后仍留在
     * customModels 里，所以还能再打开，不会因为一次误关就丢掉定义。
     */
    route(`${API_PREFIX}/models/toggle`, 'POST', async (req, res) => {
      const body = await readJson(req)
      const providerId = String(body.provider ?? '')
      const capability = String(body.capability ?? '')
      const id = String(body.id ?? '')
      const enabled = body.enabled === true
      if (providers[providerId] === undefined || !CAPABILITY_ORDER.includes(capability) || id === '') {
        send(res, 400, { error: '参数不完整：需要 provider、capability 和 id' })
        return
      }
      const settings = await readSettings()
      const key = modelKey(providerId, capability, id)
      const disabled = new Set(settings.disabledModels)
      if (enabled) disabled.delete(key)
      else disabled.add(key)
      await writeSettings({ disabledModels: [...disabled] })
      send(res, 200, await status(), { private: true })
    })

    /** 新增一个自定义模型。只接受合法 id，避免把空格和括号写进去破坏选择框解析。 */
    route(`${API_PREFIX}/models/add`, 'POST', async (req, res) => {
      const body = await readJson(req)
      const providerId = String(body.provider ?? '')
      const capability = String(body.capability ?? '')
      const id = String(body.id ?? '').trim()
      const label = String(body.label ?? '').trim()
      if (providers[providerId] === undefined || !CAPABILITY_ORDER.includes(capability)) {
        send(res, 400, { error: '请先选服务商和能力' })
        return
      }
      if (id === '') {
        send(res, 400, { error: '模型 ID 不能为空' })
        return
      }
      // 选择框的选项文字以 (id) 结尾，id 里再出现括号会让解析取错。
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) {
        send(res, 400, { error: '模型 ID 只能包含字母、数字与 . _ : -，且以字母或数字开头' })
        return
      }
      const settings = await readSettings()
      if (settings.customModels.some(entry =>
        entry.provider === providerId && entry.capability === capability && entry.id === id)) {
        send(res, 409, { error: `这个模型已经在列表里了：${id}` })
        return
      }
      await writeSettings({
        customModels: [...settings.customModels, { provider: providerId, capability, id, label: label || id, note: '自定义' }],
      })
      send(res, 200, await status(), { private: true })
    })

    /** 删除一个自定义模型（内置模型删不掉，只能关掉）。 */
    route(`${API_PREFIX}/models/remove`, 'POST', async (req, res) => {
      const body = await readJson(req)
      const providerId = String(body.provider ?? '')
      const capability = String(body.capability ?? '')
      const id = String(body.id ?? '')
      const settings = await readSettings()
      const customModels = settings.customModels.filter(entry =>
        !(entry.provider === providerId && entry.capability === capability && entry.id === id))
      if (customModels.length === settings.customModels.length) {
        send(res, 404, { error: '没有这个自定义模型（内置模型只能关闭，不能删除）' })
        return
      }
      // 连同它的关闭记录一起清掉，避免留下一条指向不存在模型的键。
      const disabledModels = settings.disabledModels.filter(key => key !== modelKey(providerId, capability, id))
      await writeSettings({ customModels, disabledModels })
      send(res, 200, await status(), { private: true })
    })

    return () => {
      for (const dispose of disposers) {
        try { dispose() } catch { /* 卸载期的单条失败不该拦住其余清理 */ }
      }
    }
  }, 'media-studio: settings routes')

  // -------------------------------------------------------------------------
  // 产物文件服务
  //
  // 聊天里的 Markdown 图片必须是一个浏览器能直接取的同源地址。file:// 在页面里
  // 会被当成外部协议拒掉，所以产物统一由这条路由按文件名回给页面。
  // 只按「当前存储目录 + 文件名」解析，不接受任何路径穿越。
  // -------------------------------------------------------------------------

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: FILES_PREFIX,
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD' })
        res.end()
        return
      }
      const untrusted = trusted(req)
      if (untrusted !== undefined) {
        res.writeHead(403)
        res.end()
        return
      }
      const { directory } = await readSettings()
      // 非法百分号转义（如 /files/%E0%A4%A）会让 decodeURIComponent 抛 URIError。
      // 这个 handler 没有 route() 那层 try/catch，抛出去就是未捕获的 promise 拒绝，所以必须就地挡住。
      let requested
      try {
        requested = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname.slice(FILES_PREFIX.length + 1) || '')
      } catch {
        res.writeHead(400)
        res.end()
        return
      }
      // 只允许纯文件名：任何分隔符、.. 或绝对路径都直接拒绝。
      if (requested === '' || requested.includes('/') || requested.includes('\\') || requested.includes('..')) {
        res.writeHead(400)
        res.end()
        return
      }
      const full = join(directory, requested)
      // 二次确认解析结果仍在目录内（防止极端平台差异）。
      const root = resolvePath(directory)
      if (!resolvePath(full).startsWith(root + sep)) {
        res.writeHead(403)
        res.end()
        return
      }
      let bytes
      try {
        bytes = await readFile(full)
      } catch {
        res.writeHead(404)
        res.end()
        return
      }
      const mime = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.mp4': 'video/mp4',
        '.mov': 'video/quicktime',
        '.webm': 'video/webm',
        '.mp3': 'audio/mpeg',
        '.wav': 'audio/wav',
        '.m4a': 'audio/mp4',
        '.aac': 'audio/aac',
        '.ogg': 'audio/ogg',
        '.pcm': 'application/octet-stream',
      }[extname(requested).toLowerCase()] ?? 'application/octet-stream'
      res.writeHead(200, {
        'content-type': mime,
        'content-length': bytes.length,
        'cache-control': 'private, max-age=300',
        'x-content-type-options': 'nosniff',
      })
      if (req.method === 'HEAD') res.end()
      else res.end(bytes)
    },
  }), 'media-studio: served files')

  // -------------------------------------------------------------------------
  // Agent 工具
  //
  // 工具是这四个能力的唯一生成入口：设置页只配 Key，不画图。
  // -------------------------------------------------------------------------

  /** 每个工具的输出都走这里：正文里带 markdown，聊天里能直接看/点。 */
  const textOutput = schema => ({
    schema,
    render(_args, value) {
      const record = typeof value === 'object' && value !== null ? value : {}
      const lines = []
      if (typeof record.summary === 'string') lines.push(record.summary)
      if (typeof record.hint === 'string' && record.hint !== '') lines.push('', record.hint)
      return [{ type: 'text', text: lines.join('\n') }]
    },
  })

  ctx.effect(() => {
    const tools = ctx.get('tools')
    if (tools === undefined) {
      ctx.logger?.warn?.('media-studio: 没有 tools 服务，生成工具未注册（设置页不受影响）')
      return
    }
    const disposers = []

    // ---- 生图 ----
    disposers.push(tools.register({
      name: 'media_draw_image',
      description: [
        '用国内三家大模型（阿里百炼万相、字节方舟 Seedream、MiniMax）生成图片。',
        '',
        '什么时候用：用户要一张图、插画、封面、海报、头像，或要基于一张参考图改图。',
        '',
        '怎么用：',
        '- prompt 写清主体、风格、构图、光线。用户给了主体就别反问风格，自己补。',
        '- 用户只说「画个图」没给主体时，先问「想画什么」，不要自己编主体。',
        '- **不要自己指定 model**：本工具会在生成前弹出选择框让用户挑模型（各家的模型在画质、速度、'
          + '单价上差别很大，这个决定必须由用户做）。只有用户在这轮对话里已经明确点名了某个模型时，',
        '才把那个名字填进 model 参数。',
        '- 用户没点名服务商时也不要填 provider：工具会把**所有配好 Key 的服务商**的模型汇总在同一个选择框里（按服务商分组）让他挑，选哪家就用哪家。',
        '- quality 支持 1K / 2K，留空用设置页默认（初始为 1K）；对阿里千问图像与字节方舟生效。MiniMax 写比例（16:9）到 size。',
        '- 阿里也可以用 size 直接给具体尺寸「宽*高」（如 1024*1024），填了就覆盖 quality。不确定就留空。',
        '',
        '结果：返回图片 URL（24 小时后失效）和已落盘的本地路径。回复里用 markdown 图片语法展示，',
        '有本地 path 时优先用 path，并提醒链接会过期。',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', minLength: 1, description: '画面描述。写清主体、风格、构图、光线，300 字以内。' },
          provider: { type: 'string', enum: PROVIDER_ORDER, description: '可选。用户点名了某家才填；留空则自动选已配好 Key 的一家。' },
          model: { type: 'string', description: '可选。只在用户已明确点名某个模型时填；留空会弹出选择框让用户挑。' },
          quality: { type: 'string', enum: ['1K', '2K'], description: '可选。图片质量档位：1K 更快更便宜，2K 更清晰更大。留空用设置页默认（初始 1K）。' },
          size: { type: 'string', description: '可选。阿里：具体尺寸「宽*高」（如 1024*1024），填了覆盖 quality；字节：档位 1K/2K/4K；MiniMax：比例 16:9。' },
          reference_image: { type: 'string', description: '可选。参考图，公网 URL 或本地绝对路径，用于改图。' },
          count: { type: 'integer', minimum: 1, maximum: 4, description: '可选。生成张数，默认 1。' },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      output: textOutput({
        type: 'object',
        properties: {
          url: { type: 'string', description: '图片地址（上游临时签名 URL）。' },
          path: { type: 'string', description: '已落盘的本地绝对路径。' },
          extraUrls: { type: 'array', items: { type: 'string' }, description: '多张时其余图片。' },
          summary: { type: 'string' },
          hint: { type: 'string' },
        },
        required: ['url', 'summary'],
        additionalProperties: true,
      }),
      timeoutMs: 300_000,
      async execute(args, exec) {
        const resolved = await resolveModel({
          capability: 'image',
          provider: args.provider,
          model: args.model,
          exec,
        })
        if (resolved.userInstruction !== undefined) {
          return {
            url: '',
            path: '',
            extraUrls: [],
            ...modelFollowUp('image', resolved.providerId, resolved.userInstruction, resolved.availableModels),
          }
        }
        const targets = await expandTargets(resolved, 'image')
        if (targets.length === 0) throw new ProviderError('media-studio', '没有可用的生图模型，请先到设置的「多媒体生成」里打开至少一个。')

        // 参数校验：跨服务商对比时每个 target 各按自己的规则判，问题合并后一次性问用户。
        // 用户不点头就什么都不生成，避免静默夹取后照旧扣费。
        const perTargetIssues = targets.map(target => ({
          key: `${target.providerId}/${target.model}`,
          issues: validateImageArgs({
            providerId: target.providerId,
            quality: args.quality,
            size: args.size,
            count: args.count,
          }),
        }))
        const allIssues = uniqueIssues(perTargetIssues.flatMap(entry => entry.issues))
        // 按「服务商/模型」记下建议值：同一服务商下不同模型的规则可能不同（如阿里的 size 能否给像素）。
        const adjusted = {}
        if (allIssues.length > 0) {
          const decision = await confirmAdjustments(allIssues, exec)
          if (decision === 'cancel') {
            return {
              url: '',
              path: '',
              extraUrls: [],
              needsFollowUp: false,
              summary: '已取消：参数不合法且用户选择不调整。',
            }
          }
          for (const { key, issues } of perTargetIssues) {
            if (issues.length === 0) continue
            adjusted[key] = { ...(adjusted[key] ?? {}), ...Object.fromEntries(issues.map(issue => [issue.field, issue.suggestion])) }
          }
        }

        const referenceImage = args.reference_image !== undefined && args.reference_image !== ''
          ? await inputUrl(args.reference_image)
          : undefined
        // 每家的默认质量档位 / 画面比例不同，参数按目标各自的服务商来算，不能跨家共用。
        const buildParams = target => {
          // 校验给出的建议值优先，没有才用用户原值，最后才落到设置页默认。
          const patch = adjusted[`${target.providerId}/${target.model}`] ?? {}
          const quality = patch.quality ?? args.quality
          const size = patch.size ?? args.size
          const count = patch.count ?? args.count
          const params = { prompt: args.prompt, n: count, model: target.model }
          if (target.provider.id === 'minimax') {
            // H3-Image：quality 档位对应 area（1K / 2K / 4K）；比例走 aspect_ratio。
            params.aspectRatio = target.providerDefaults.imageAspectRatio
            params.area = quality ?? target.providerDefaults.imageQuality
          } else {
            params.size = quality ?? target.providerDefaults.imageQuality
          }
          if (size !== undefined && size !== '') {
            if (target.provider.id === 'minimax') {
              // MiniMax 的 size 有两种语义，混在一起会被静默吞掉：具体像素（1024x1024）与宽高比（16:9）。
              // 上游对「size 是像素却还带 aspect_ratio」会直接 400，所以必须在这里分流。
              if (/^\d{2,5}\s*[*xX×]\s*\d{2,5}$/.test(size.trim())) {
                params.size = size
                delete params.aspectRatio
                delete params.area
              } else {
                params.aspectRatio = size
              }
            } else {
              params.size = size
            }
          }
          if (referenceImage !== undefined) params.image = referenceImage
          return params
        }
        const runOne = async target => {
          const params = buildParams(target)
          const result = await target.provider.image(target.keys, params)
          const saved = await saveMediaFromUrl(result.url, 'png')
          return { ...target, model: result.meta?.model ?? target.model, params, result, saved }
        }
        // 用户确认过调整的，在结果里说清楚改了什么，避免他以为自己是按原参数拿到的图。
        const describeAdjustment = target => {
          const patch = adjusted[`${target.providerId}/${target.model}`]
          if (patch === undefined) return ''
          const parts = []
          if (patch.quality !== undefined && patch.quality !== args.quality) parts.push(`质量 ${args.quality}→${patch.quality}`)
          if (patch.size !== undefined && patch.size !== args.size) parts.push(`尺寸 ${args.size}→${patch.size}`)
          if (patch.count !== undefined && patch.count !== args.count) parts.push(`张数 ${args.count}→${patch.count}`)
          return parts.length === 0 ? '' : `（已按你的确认调整：${parts.join('，')}）`
        }

        if (targets.length === 1) {
          const done = await runOne(targets[0])
          const { provider } = done
          // 用服务地址而不是 file://：后者在页面里会被当成外部协议拒掉，图根本显示不出来。
          const summary = [
            `![${provider.label} 生成的图片](${done.saved.served})`,
            '',
            `生图 · 服务商：${provider.label} · 模型：\`${done.model}\`${done.params.n > 1 ? ` · ${done.params.n} 张` : ''}${describeAdjustment(done)}`,
          ].join('\n')
          return {
            url: done.result.url,
            path: done.saved.path,
            extraUrls: done.result.extraUrls ?? [],
            summary,
            hint: done.saved.path === ''
              ? '上游链接约 24 小时后失效，而且刚才没能取回到本地。'
              : `已保存到：${done.saved.path}\n\n上游链接约 24 小时后失效，本地文件长期有效。`,
          }
        }

        // 多模型对比模式：并行跑每个目标，单个失败不影响其余出图。
        const settled = await Promise.allSettled(targets.map(runOne))
        const successes = settled.filter(item => item.status === 'fulfilled').map(item => item.value)
        if (successes.length === 0) {
          throw settled[0].reason
        }
        const blocks = []
        const paths = []
        for (let i = 0; i < settled.length; i++) {
          const item = settled[i]
          const target = targets[i]
          const who = `${providers[target.providerId].label} · ${target.model}`
          if (item.status === 'fulfilled') {
            blocks.push(`![${item.value.provider.label} · ${item.value.model}](${item.value.saved.served})\n\n生图 · 服务商：${item.value.provider.label} · 模型：\`${item.value.model}\`${item.value.params.n > 1 ? ` · ${item.value.params.n} 张` : ''}${describeAdjustment(item.value)}`)
            if (item.value.saved.path !== '') paths.push(`${who}: ${item.value.saved.path}`)
          } else {
            const reason = item.reason instanceof Error ? item.reason.message : String(item.reason)
            blocks.push(`${who} 生成失败：${reason}`)
          }
        }
        return {
          url: successes[0].result.url,
          path: successes[0].saved.path,
          extraUrls: successes.slice(1).map(s => s.result.url),
          paths,
          summary: blocks.join('\n\n---\n\n'),
          hint: paths.length === 0
            ? '上游链接约 24 小时后失效，而且刚才没能取回到本地。'
            : `已保存到：\n${paths.join('\n')}\n\n上游链接约 24 小时后失效，本地文件长期有效。`,
        }
      },
    }))

    // ---- 生视频 ----
    disposers.push(tools.register({
      name: 'media_draw_video',
      description: [
        '用国内三家大模型（阿里百炼万相、字节方舟 Seedance、MiniMax Hailuo）生成视频。',
        '',
        '什么时候用：用户要一段动态视频、动画、转场，或要基于一张图做图生视频。',
        '',
        '怎么用：',
        '- prompt 写清画面运动、镜头、节奏。用户给了主体就别反问细节。',
        '- duration 秒数：阿里与字节 4~30 秒，MiniMax H3 4~15 秒。用户给的范围外也没关系，照原值传，工具会弹窗让用户确认是否按建议值继续。',
        '- **不要自己指定 model**：本工具会在生成前弹出选择框让用户挑模型。只有用户已明确点名某个模型时才填。',
        '- 用户没点名服务商时也不要填 provider：工具会把所有配好 Key 的服务商的模型汇总在同一个选择框里让他挑。',
        '',
        '本工具是同步等待型：提交任务后自己轮询到出片才返回，通常几十秒到几分钟。',
        '结果返回视频 URL（24 小时后失效）和本地已落盘路径，回复里用 markdown 链接展示。',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', minLength: 1, description: '画面与运动描述。' },
          provider: { type: 'string', enum: PROVIDER_ORDER, description: '可选。用户点名了某家才填；留空则自动选已配好 Key 的一家。' },
          model: { type: 'string', description: '可选。只在用户已明确点名某个模型时填；留空会弹出选择框让用户挑。' },
          duration: { type: 'integer', minimum: 4, maximum: 30, description: '可选。时长秒数，默认 5，最短 4 秒（阿里 wan3.0 与字节 Seedance 2.5 支持 4~30 秒；MiniMax H3 支持 4~15 秒，超出范围会弹窗确认）。' },
          resolution: { type: 'string', enum: ['480P', '720P', '768P', '1080P', '2K'], description: '可选。清晰度：480P 最快最便宜，720P 均衡，1080P 最清晰。MiniMax H3 只支持 768P / 2K；不在该模型支持范围内时会弹窗确认。留空用各家的设置页默认。' },
          ratio: { type: 'string', description: '可选。画面比例，如 16:9 / 9:16 / 1:1 / adaptive，留空由模型决定。' },
          reference_image: { type: 'string', description: '可选。首帧图，公网 URL 或本地路径，用于图生视频。' },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      output: textOutput({
        type: 'object',
        properties: {
          url: { type: 'string' },
          path: { type: 'string' },
          summary: { type: 'string' },
          hint: { type: 'string' },
        },
        required: ['url', 'summary'],
        additionalProperties: true,
      }),
      timeoutMs: 570_000,
      async execute(args, exec) {
        const resolved = await resolveModel({
          capability: 'video',
          provider: args.provider,
          model: args.model,
          exec,
        })
        if (resolved.userInstruction !== undefined) {
          return {
            url: '',
            path: '',
            ...modelFollowUp('video', resolved.providerId, resolved.userInstruction, resolved.availableModels),
          }
        }
        const targets = await expandTargets(resolved, 'video')
        if (targets.length === 0) throw new ProviderError('media-studio', '没有可用的生视频模型，请先到设置的「多媒体生成」里打开至少一个。')
        const referenceImage = args.reference_image !== undefined && args.reference_image !== ''
          ? await inputUrl(args.reference_image)
          : undefined

        // 参数校验：跨服务商对比时每个 target 各按自己的规则判（同是 20 秒，阿里合法、
        // MiniMax 越界），问题合并后一次性问用户。用户不点头就什么都不生成。
        const perTargetIssues = targets.map(target => ({
          key: `${target.providerId}/${target.model}`,
          issues: validateVideoArgs({
            providerId: target.providerId,
            model: target.model,
            duration: args.duration,
            resolution: args.resolution,
            ratio: args.ratio,
            hasImage: referenceImage !== undefined,
          }),
        }))
        const allIssues = uniqueIssues(perTargetIssues.flatMap(entry => entry.issues))
        // 按「服务商/模型」记下建议值：同一次调用里 20 秒对阿里合法、对 MiniMax 要降到 15；
        // 1080P 对 Seedance 2.5 合法、对 2.5-flash 要降档，规则是精确到模型的。
        const adjusted = {}
        if (allIssues.length > 0) {
          const decision = await confirmAdjustments(allIssues, exec)
          if (decision === 'cancel') {
            return {
              url: '',
              path: '',
              needsFollowUp: false,
              summary: '已取消：参数不合法且用户选择不调整。',
            }
          }
          for (const { key, issues } of perTargetIssues) {
            if (issues.length === 0) continue
            adjusted[key] = { ...(adjusted[key] ?? {}), ...Object.fromEntries(issues.map(issue => [issue.field, issue.suggestion])) }
          }
        }

        // 兜底夹取保留：校验通过后走的是建议值 / 原值，这里的夹取只用来挡住漏网的值。
        // 字节对越界参数返回的偏偏是 404 而不是 400，很容易被误判成接口或鉴权问题，所以必须挡住。
        const requestedDuration = Math.min(30, Math.max(4, Number(args.duration) || 5))
        const buildParams = target => {
          // 优先用校验给出的建议值，其次用户原值（未传时落到默认 5 秒），最后才夹到合法区间：
          // 阿里 wan3.0 与字节 Seedance 2.5 支持 4~30 秒；MiniMax H3 支持 4~15 秒，超出会被上游拒绝。
          const patch = adjusted[`${target.providerId}/${target.model}`] ?? {}
          const pending = Math.min(30, Math.max(4, Number(patch.duration ?? args.duration) || requestedDuration))
          const duration = target.provider.id === 'minimax' ? Math.min(pending, 15) : pending
          const params = {
            prompt: args.prompt,
            model: target.model,
            duration,
            resolution: patch.resolution ?? args.resolution ?? target.providerDefaults.videoResolution,
            ratio: patch.ratio ?? args.ratio,
          }
          if (referenceImage !== undefined) params.image = referenceImage
          return params
        }

        // 把「实际发给上游的参数」与「用户原话」做个对照：发生过修正就必须在结果里说清楚，
        // 否则用户要 20 秒、MiniMax 按建议改成 15 秒，回执却写 20s，会被当成上游偷工减料。
        const describeAdjustment = target => {
          const patch = adjusted[`${target.providerId}/${target.model}`]
          if (patch === undefined) return ''
          const parts = []
          if (patch.duration !== undefined && patch.duration !== args.duration) parts.push(`时长 ${args.duration}→${patch.duration} 秒`)
          if (patch.resolution !== undefined && patch.resolution !== args.resolution) parts.push(`清晰度 ${args.resolution}→${patch.resolution}`)
          if (patch.ratio !== undefined && patch.ratio !== args.ratio) parts.push(`比例 ${args.ratio}→${patch.ratio}`)
          return parts.length === 0 ? '' : `（已按你的确认调整：${parts.join('，')}）`
        }

        const runOneVideo = async target => {
          const { provider, keys } = target
          const params = buildParams(target)
          const started = await provider.videoStart(keys, params)
          if (started.taskId === undefined) throw new ProviderError(provider.id, '上游没有返回任务 ID')

          // 轮询到终态：内部上限比宿主给的 570s 短一截，好让失败先由这里报出去。
          const deadline = Date.now() + 540_000
          let last = 'queued'
          for (;;) {
            const snapshot = await provider.videoPoll(keys, started.taskId)
            if (snapshot.failed) {
              throw new ProviderError(provider.id, `生成失败：${snapshot.error ?? snapshot.status}`, {
                detail: `taskId: ${started.taskId}`,
              })
            }
            if (snapshot.done) {
              const saved = await saveMediaFromUrl(snapshot.url, 'mp4')
              return { ...target, params, url: snapshot.url, saved }
            }
            last = snapshot.status ?? last
            if (Date.now() > deadline) {
              throw new ProviderError(provider.id, `等待出片超时（当前状态 ${last}）`, {
                detail: `任务可能仍在上游运行，taskId: ${started.taskId}`,
              })
            }
            await new Promise(resolve => setTimeout(resolve, 5000))
          }
        }

        if (targets.length === 1) {
          const done = await runOneVideo(targets[0])
          const { provider } = done
          return {
            url: done.url,
            path: done.saved.path,
            summary: [
              `[${provider.label} 生成的视频](${done.saved.served})`,
              '',
              `生视频 · 服务商：${provider.label} · 模型：\`${done.model}\` · ${done.params.duration}s · ${done.params.resolution}${describeAdjustment(done)}`,
            ].join('\n'),
            hint: done.saved.path === ''
              ? '上游链接约 24 小时后失效，而且刚才没能取回到本地。'
              : `已保存到：${done.saved.path}\n\n上游链接约 24 小时后失效，本地文件长期有效。`,
          }
        }

        // 多模型对比模式：并行提交并轮询每个目标，单个失败不影响其余出片。
        const settled = await Promise.allSettled(targets.map(runOneVideo))
        const successes = settled.filter(item => item.status === 'fulfilled').map(item => item.value)
        if (successes.length === 0) {
          throw settled[0].reason
        }
        const blocks = []
        const paths = []
        for (let i = 0; i < settled.length; i++) {
          const item = settled[i]
          const target = targets[i]
          const who = `${providers[target.providerId].label} · ${target.model}`
          if (item.status === 'fulfilled') {
            blocks.push(`[${item.value.provider.label} · ${item.value.model}](${item.value.saved.served})\n\n生视频 · 服务商：${item.value.provider.label} · 模型：\`${item.value.model}\` · ${item.value.params.duration}s · ${item.value.params.resolution}${describeAdjustment(item.value)}`)
            if (item.value.saved.path !== '') paths.push(`${who}: ${item.value.saved.path}`)
          } else {
            const reason = item.reason instanceof Error ? item.reason.message : String(item.reason)
            blocks.push(`${who} 生成失败：${reason}`)
          }
        }
        return {
          url: successes[0].url,
          path: successes[0].saved.path,
          extraUrls: successes.slice(1).map(s => s.url),
          paths,
          summary: blocks.join('\n\n---\n\n'),
          hint: paths.length === 0
            ? '上游链接约 24 小时后失效，而且刚才没能取回到本地。'
            : `已保存到：\n${paths.join('\n')}\n\n上游链接约 24 小时后失效，本地文件长期有效。`,
        }
      },
    }))

    // ---- 语音合成 ----
    disposers.push(tools.register({
      name: 'media_speak',
      description: [
        '用国内三家大模型（阿里 CosyVoice、字节豆包语音、MiniMax T2A）把文字合成语音。',
        '',
        '什么时候用：用户要把一段文字念出来、配音、做有声内容。',
        '',
        '怎么用：',
        '- text 是要朗读的文字，尽量原样传，不要自己改写用户的内容。',
        '- voice 留空：优先用设置页里该服务商保存的默认音色；MiniMax 没设则用 male-qn-qingse；阿里未设或与所选模型不兼容时弹出音色列表让用户挑。',
        '- **字节豆包语音 3.0 音色**：默认 multi_female_jiaochuannv_v3_uranus_bigtts（娇喘女）；用户点名音色时填官方 voice_type，如 multi_female_tuanzi_v3_uranus_bigtts（团子）、multi_male_qingcang_v3_uranus_bigtts（擎苍）。',
        '- 用户点名了音色或复刻出来的音色 ID 就直接填进 voice，不再弹框。',
        '- **阿里模型音色规则**：cosyvoice-v3-flash 支持 60 个普通话系统音色（默认 longqiang_v3）；cosyvoice-v3-plus 支持 longanyang / longanhuan 及复刻音色；cosyvoice-v3.5（plus / flash）不支持系统音色，只能用 media_clone_voice 复刻出来的音色 ID。',
        '- **不要自己指定 model**：本工具会在合成前弹出选择框让用户挑模型。只有用户已明确点名时才填。',
        '- 用户没点名服务商时也不要填 provider：工具会把所有配好 Key 的服务商的模型汇总在同一个选择框里让他挑。',
        '',
        '结果会落成本地音频文件，返回路径和可播放的 file:// 地址。',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', minLength: 1, description: '要朗读的文字。' },
          provider: { type: 'string', enum: PROVIDER_ORDER, description: '可选。用户点名了某家才填；留空则自动选已配好 Key 的一家。' },
          voice: { type: 'string', description: '可选。音色 ID。阿里 CosyVoice v3.5 只能用复刻出来的音色 ID，留空优先用设置页默认音色，未设则弹出账号下的音色列表。' },
          model: { type: 'string', description: '可选。只在用户已明确点名某个模型时填；留空会弹出选择框让用户挑。' },
          format: { type: 'string', description: '可选。mp3 / wav，默认 mp3。' },
          speed: { type: 'number', minimum: 0.5, maximum: 2, description: '可选。语速倍率，默认 1。' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      output: textOutput({
        type: 'object',
        properties: {
          path: { type: 'string' },
          url: { type: 'string' },
          mime: { type: 'string' },
          summary: { type: 'string' },
          hint: { type: 'string' },
        },
        required: ['path', 'summary'],
        additionalProperties: true,
      }),
      timeoutMs: 300_000,
      async execute(args, exec) {
        const resolved = await resolveModel({
          capability: 'tts',
          provider: args.provider,
          model: args.model,
          exec,
        })
        if (resolved.userInstruction !== undefined) {
          return {
            path: '',
            url: '',
            mime: '',
            ...modelFollowUp('tts', resolved.providerId, resolved.userInstruction, resolved.availableModels),
          }
        }
        const targets = await expandTargets(resolved, 'tts')
        if (targets.length === 0) throw new ProviderError('media-studio', '没有可用的语音合成模型，请先到设置的「多媒体生成」里打开至少一个。')

        // 参数校验：语速三家区间一致，跨服务商合并时重复的 issue 会被去重成一条。
        // 用户不点头就直接取消，不去合成——合成也是按字数计费的。
        const allIssues = uniqueIssues(targets.flatMap(target => validateTtsArgs({ speed: args.speed })))
        const adjusted = {}
        if (allIssues.length > 0) {
          const decision = await confirmAdjustments(allIssues, exec)
          if (decision === 'cancel') {
            return {
              path: '',
              url: '',
              mime: '',
              needsFollowUp: false,
              summary: '已取消：参数不合法且用户选择不调整。',
            }
          }
          for (const issue of allIssues) adjusted[issue.field] = issue.suggestion
        }

        const format = args.format ?? 'mp3'
        const toExtension = mime => (mime?.includes('wav') ? 'wav' : mime?.includes('L16') ? 'pcm' : 'mp3')

        if (targets.length === 1) {
          const [target] = targets
          const { provider, keys, providerDefaults, model: targetModel } = target
          // 优先用显式传参，其次用该服务商在设置页里保存的默认音色：
          // 阿里按模型 ID 读取各自的默认音色，未设或不兼容则弹框挑；v3.5 必须有复刻音色。
          let voice = args.voice ?? ''
          if (voice.trim() === '') {
            if (provider.id === 'aliyun') {
              const savedVoice = providerDefaults.ttsVoices?.[targetModel] ?? ''
              if (voiceCompatibleWithModel(savedVoice, targetModel)) {
                voice = savedVoice
              } else {
                const askedVoice = await askVoice(provider.id, targetModel, exec)
                if (askedVoice?.userInstruction !== undefined) {
                  return {
                    path: '',
                    url: '',
                    mime: '',
                    needsFollowUp: true,
                    userInstruction: askedVoice.userInstruction,
                    summary: `用户在音色选择框里补充了要求：「${askedVoice.userInstruction}」（并非音色 ID，本次尚未合成）。`,
                    hint: '请直接按用户的补充要求重新调用 media_speak（如更换服务商、模型或音色），不要再反复向用户确认。',
                  }
                }
                voice = askedVoice?.voice ?? ''
              }
              if (targetModel.startsWith('cosyvoice-v3.5') && voice.trim() === '') {
                throw new ProviderError(
                  provider.id,
                  `\`${targetModel}\` 不支持系统音色，而账号下还没有能用于它的音色。请改选支持系统音色的 cosyvoice-v3-flash / cosyvoice-v3-plus，或先用 media_clone_voice 从 10–30 秒录音复刻一个音色。`,
                )
              }
            } else {
              const savedVoice = effectiveSpeaker(providerDefaults.ttsVoice)
              if (savedVoice !== '') voice = savedVoice
              else if (provider.id === 'bytedance') {
                // 字节 3.0 把音色放在 URL 路径里，留空会打出 /text-to-speech//streaming，
                // 拿到一个没有任何解释的 404。设置页明确允许「留空」，所以这里要说清楚下一步。
                throw new ProviderError(
                  provider.id,
                  '字节语音合成必须指定音色：请到设置的「多媒体生成」里给字节选一个默认音色，或在 voice 参数里填官方 voice_type（如 multi_female_jiaochuannv_v3_uranus_bigtts）。',
                )
              }
            }
          }
          const result = await provider.tts(keys, {
            text: args.text,
            speaker: voice,
            model: targetModel,
            format,
            // 校验给的建议值优先，没有才用用户原值。
            speed: adjusted.speed ?? args.speed,
          })
          const saved = await saveBase64Media(result.base64, toExtension(result.mime))
          return {
            path: saved.path,
            url: saved.served,
            mime: result.mime,
            summary: [
              `语音合成 · 服务商：${provider.label} · 模型：\`${targetModel}\`${voice.trim() === '' ? '' : ` · 音色：\`${voice}\``}`,
              '',
              `[点这里听或下载](${saved.served})`,
            ].join('\n'),
            hint: `共 ${args.text.length} 字，已保存到：${saved.path}`,
          }
        }

        // 多模型对比模式：为每个目标按「服务商 + 模型」各自解析音色并并行合成，单个失败不影响其余出声。
        // 阿里的复刻音色列表只拉一次，供所有阿里目标共用。
        let aliyunClonedVoices = []
        if (targets.some(t => t.provider.id === 'aliyun')) {
          const aliyunTarget = targets.find(t => t.provider.id === 'aliyun')
          try {
            aliyunClonedVoices = await providers.aliyun.listVoices(aliyunTarget.keys)
          } catch {
            aliyunClonedVoices = []
          }
        }
        const pickBatchVoice = target => {
          const { provider, providerDefaults, model: targetModel } = target
          const explicit = (args.voice ?? '').trim()
          if (provider.id !== 'aliyun') return explicit || effectiveSpeaker(providerDefaults.ttsVoice)
          const savedVoice = (providerDefaults.ttsVoices?.[targetModel] ?? '').trim()
          if (explicit !== '' && voiceCompatibleWithModel(explicit, targetModel)) return explicit
          if (savedVoice !== '' && voiceCompatibleWithModel(savedVoice, targetModel)) return savedVoice
          const sys = ALIYUN_SYSTEM_VOICES.find(v => Array.isArray(v.models) && v.models.includes(targetModel))
          if (sys !== undefined) return sys.id
          const cloned = aliyunClonedVoices.find(v => v.targetModel === targetModel && (v.status === 'OK' || v.status === ''))
            ?? aliyunClonedVoices.find(v => v.targetModel === targetModel)
          if (cloned !== undefined) return cloned.id
          if (targetModel.startsWith('cosyvoice-v3.5')) {
            throw new ProviderError(provider.id, '不支持系统音色且账号下没有对应复刻音色')
          }
          return ''
        }

        const settled = await Promise.allSettled(targets.map(async target => {
          const voice = pickBatchVoice(target)
          const result = await target.provider.tts(target.keys, {
            text: args.text,
            speaker: voice,
            model: target.model,
            format,
            // 校验给的建议值优先，没有才用用户原值。
            speed: adjusted.speed ?? args.speed,
          })
          const saved = await saveBase64Media(result.base64, toExtension(result.mime))
          return { ...target, voice, result, saved }
        }))
        const successes = settled.filter(item => item.status === 'fulfilled').map(item => item.value)
        if (successes.length === 0) {
          throw settled[0].reason
        }
        const blocks = []
        const paths = []
        for (let i = 0; i < settled.length; i++) {
          const item = settled[i]
          const target = targets[i]
          const who = `${providers[target.providerId].label} · ${target.model}`
          if (item.status === 'fulfilled') {
            blocks.push(`语音合成 · 服务商：${item.value.provider.label} · 模型：\`${item.value.model}\`${item.value.voice === '' ? '' : ` · 音色：\`${item.value.voice}\``}\n\n[点这里听或下载](${item.value.saved.served})`)
            paths.push(`${who}: ${item.value.saved.path}`)
          } else {
            const reason = item.reason instanceof Error ? item.reason.message : String(item.reason)
            blocks.push(`${who} 合成失败：${reason}`)
          }
        }
        return {
          path: successes[0].saved.path,
          url: successes[0].saved.served,
          mime: successes[0].result.mime,
          extraUrls: successes.slice(1).map(s => s.saved.served),
          paths,
          summary: blocks.join('\n\n---\n\n'),
          hint: `共 ${args.text.length} 字，已保存到：\n${paths.join('\n')}`,
        }
      },
    }))

    // ---- 语音复刻 ----
    disposers.push(tools.register({
      name: 'media_clone_voice',
      description: [
        '用阿里百炼、字节豆包语音或 MiniMax 复刻一个音色。',
        '',
        '什么时候用：用户想用自己的录音做一个音色，之后拿它念任意文字。',
        '',
        '怎么用：',
        '- audio 是样本：公网 URL、本地绝对路径或 file:// 地址都行。建议 10–30 秒单人干声。',
        '- voice_id 是给这个音色起的名字，字母开头，8–256 位，只能用字母数字下划线短横线。',
        '  字节可以改用 speaker_slot 填控制台已购的 S_ 开头槽位（省一笔槽位费）。',
        '- provider 留空时自动挑第一个配好 Key 的；复刻前会弹出选择框让用户挑模型。',
        '',
        '注意：字节要训练几十秒到几分钟，本工具会等到训练结束才返回。',
        '阿里与 MiniMax 是一次性返回。成功后把音色 ID 告诉用户，之后可以用 media_speak 的 voice 参数引用它。',
        '（这个工具当前在设置页里隐藏，但仍可直接调用；复刻出的音色 ID 用于 media_speak 的 voice。）',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          audio: { type: 'string', minLength: 1, description: '声音样本：公网 URL、本地绝对路径或 file:// 地址。' },
          voice_id: { type: 'string', description: '音色名，字母开头，8–256 位。' },
          provider: { type: 'string', enum: PROVIDER_ORDER, description: '可选。用户点名了某家才填；留空则自动选已配好 Key 的一家。' },
          model: { type: 'string', description: '可选。只在用户已明确点名某个模型时填；留空会弹出选择框让用户挑（阿里这里是目标模型，合成时要用同一个）。' },
          speaker_slot: { type: 'string', description: '可选。字节预付费音色槽位，形如 S_xxxx，留空按后付费自定义音色处理。' },
          demo_text: { type: 'string', description: '可选。试听文本。' },
        },
        required: ['audio', 'voice_id'],
        additionalProperties: false,
      },
      output: textOutput({
        type: 'object',
        properties: {
          voiceId: { type: 'string' },
          status: { type: 'string' },
          summary: { type: 'string' },
          hint: { type: 'string' },
        },
        required: ['voiceId', 'summary'],
        additionalProperties: true,
      }),
      timeoutMs: 480_000,
      async execute(args, exec) {
        // 先把样本读进来再查 Key：文件不存在是用户当下能立刻修的事，
        // 被「没配 Key」挡在前面会让他白跑一趟设置页。
        const isRemote = /^https?:\/\//i.test(args.audio)
        const loadedSample = isRemote ? undefined : await loadLocalAudio(stripFileUrl(args.audio))

        // 复刻要先定服务商（决定字段形态），再让用户挑该家的模型。
        const resolved = await resolveModel({
          capability: 'voiceClone',
          provider: args.provider,
          model: args.model,
          exec,
        })
        if (resolved.userInstruction !== undefined) {
          return {
            voiceId: '',
            status: 'pending_instruction',
            ...modelFollowUp('voiceClone', resolved.providerId, resolved.userInstruction, resolved.availableModels),
          }
        }
        const { providerId, model } = resolved
        const { provider, keys } = await pickProvider('voiceClone', providerId)
        const params = {
          customSpeakerId: args.voice_id,
          speakerId: args.speaker_slot,
          demoText: args.demo_text,
          targetModel: model,
          model,
        }

        if (provider.id === 'aliyun') {
          // 百炼收公网 URL 或 data URI；本地文件转成 data URI。
          if (isRemote) params.audioUrl = args.audio
          else {
            params.audioBase64 = loadedSample.base64
            params.mime = loadedSample.mime
          }
        } else {
          const loaded = isRemote ? await fetchAsBase64(args.audio) : loadedSample
          params.audioBase64 = loaded.base64
          params.mime = loaded.mime
          params.fileName = loaded.fileName ?? 'sample.wav'
          params.format = (loaded.fileName ?? 'sample.wav').split('.').pop().toLowerCase()
          params.voiceId = args.voice_id
        }

        const started = await provider.voiceStart(keys, params)
        const voiceId = started.taskId
        if (started.done === true) {
          return {
            voiceId,
            status: 'ready',
            summary: `音色已就绪 · 服务商：${provider.label}\n\n音色 ID：\`${voiceId}\``,
            hint: `之后用 media_speak 调用时把 voice 填成 \`${voiceId}\` 即可。`,
          }
        }

        const deadline = Date.now() + 420_000
        let last = started.status ?? 'training'
        for (;;) {
          const snapshot = await provider.voicePoll(keys, voiceId)
          if (snapshot.failed) {
            throw new ProviderError(provider.id, `音色训练失败：${snapshot.error ?? snapshot.status}`)
          }
          if (snapshot.done) {
            return {
              voiceId,
              status: snapshot.status ?? 'ready',
              summary: `音色已就绪 · 服务商：${provider.label}\n\n音色 ID：\`${voiceId}\``,
              hint: `之后用 media_speak 调用时把 voice 填成 \`${voiceId}\` 即可。${
                provider.id === 'bytedance' ? ' 注意：后付费自定义音色首次合成即收槽位费，7 天不合成会被删除。' : ''
              }`,
            }
          }
          last = snapshot.status ?? last
          if (Date.now() > deadline) {
            throw new ProviderError(provider.id, `等待音色训练超时（当前状态 ${last}）`, {
              detail: `训练可能仍在上游进行，speaker: ${voiceId}`,
            })
          }
          await new Promise(resolve => setTimeout(resolve, 5000))
        }
      },
    }))

    return () => {
      for (const dispose of disposers) {
        try { dispose() } catch { /* 同上 */ }
      }
    }
  }, 'media-studio: generation tools')

  /** 把工具/接口的输入统一成适配器能收的地址：URL 原样，本地文件转 data URI。 */
  async function inputUrl(value) {
    if (/^https?:\/\//i.test(value)) return value
    if (/^data:/i.test(value)) return value
    const loaded = await loadLocalAudio(stripFileUrl(value))
    return `data:${loaded.mime};base64,${loaded.base64}`
  }

  /** `file:///C:/a.png` 与裸路径都收，统一成文件系统路径。 */
  function stripFileUrl(value) {
    if (!/^file:\/\//i.test(value)) return value
    const parsed = new URL(value)
    // Windows 的 file:///C:/x 会解析出前导斜杠，去掉它才是可用路径。
    const decoded = decodeURIComponent(parsed.pathname)
    return /^\/[A-Za-z]:/.test(decoded) ? decoded.slice(1) : decoded
  }

  /** 读一个本地文件成 base64，顺带按扩展名猜 MIME。 */
  async function loadLocalAudio(path) {
    let buffer
    try {
      buffer = await readFile(path)
    } catch (error) {
      throw new ProviderError('media-studio', `读不到这个本地文件：${path}（${error instanceof Error ? error.message : String(error)}）`)
    }
    if (buffer.length > 20 * 1024 * 1024) throw new ProviderError('media-studio', '输入文件超过 20 MB')
    const extension = path.split('.').pop()?.toLowerCase() ?? 'wav'
    const mime = {
      wav: 'audio/wav',
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
      aac: 'audio/aac',
      ogg: 'audio/ogg',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
    }[extension] ?? 'application/octet-stream'
    return { base64: buffer.toString('base64'), mime, fileName: path.split(/[\\/]/).pop() ?? `sample.${extension}` }
  }

  /**
   * 把远端产物取回落盘，返回路径与服务地址。
   *
   * 扩展名按上游真实的 content-type 定，不能一律写 .png —— 阿里默认回的是
   * JPEG，存成 .png 会让下游工具（以及用户）按错误的格式去解析。
   */
  async function saveMediaFromUrl(url, fallbackExtension) {
    const { directory } = await readSettings()
    try {
      const loaded = await fetchAsBase64(url)
      const saved = await saveMedia(loaded.base64, extensionForMime(loaded.mime) ?? fallbackExtension, directory)
      return { ...saved, served: servedUrl(saved.name) }
    } catch {
      // 取不回来就用上游地址兜底，至少图还能看。
      return { path: '', url, served: url }
    }
  }

  /** 落一段 base64 到配置目录，返回路径与服务地址。 */
  async function saveBase64Media(base64, extension) {
    const { directory } = await readSettings()
    const saved = await saveMedia(base64, extension, directory)
    return { ...saved, served: servedUrl(saved.name) }
  }

  /** content-type → 扩展名；认不出来就返回 undefined，由调用方给兜底。 */
  function extensionForMime(mime) {
    const base = String(mime).split(';')[0].trim().toLowerCase()
    return {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'video/mp4': 'mp4',
      'video/quicktime': 'mov',
      'video/webm': 'webm',
      'audio/mpeg': 'mp3',
      'audio/mp3': 'mp3',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
      'audio/mp4': 'm4a',
      'audio/aac': 'aac',
      'audio/ogg': 'ogg',
    }[base]
  }
}

export const inject = ['webServer']

export const name = 'media-studio'
