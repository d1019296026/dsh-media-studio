/**
 * Media Studio 的 Host 半。
 *
 * 两件事：
 *   1. 给设置页一条同源 HTTP 路由，读写本机凭证（`/media-studio/api`）。
 *   2. 注册四个 agent 工具，让用户在对话里直接生成图片、视频、语音。
 *
 * 密钥只解析在 Host 进程里：浏览器拿到的永远只是「配没配」的布尔值。
 */

import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { basename, extname, join, resolve as resolvePath, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { capabilityMatrix, MODEL_CATALOG, ProviderError, providers } from './providers.js'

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

/** 需要保存的密钥字段；每项是一个 credential reference 名。 */
const KEY_REFS = {
  dashscopeApiKey: 'DASHSCOPE_API_KEY',
  arkApiKey: 'ARK_API_KEY',
  speechApiKey: 'SPEECH_API_KEY',
  speechAppId: 'SPEECH_APP_ID',
  speechAccessToken: 'SPEECH_ACCESS_TOKEN',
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
  speechAccessToken: ['SPEECH_ACCESS_TOKEN', 'DOUBAO_SPEECH_ACCESS_TOKEN'],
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

/** 只信任本机 host 与同源 Origin，挡住 DNS rebinding 与跨站取用。 */
function trusted(req) {
  const host = req.headers.host ?? ''
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
  const localHost = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
  if (!localHost) return 'host-not-trusted'
  const origin = req.headers.origin
  if (origin === undefined) {
    // 会花钱的接口不接受「没有 Origin」的请求：浏览器发出的跨站 POST 一定带
    // Origin，缺省它意味着这不是页面发起的。
    return req.method === 'POST' ? 'origin-required' : undefined
  }
  try {
    const parsed = new URL(origin)
    const originHost = parsed.hostname
    const localOrigin = originHost === '127.0.0.1' || originHost === 'localhost' || originHost === '::1'
    return localOrigin ? undefined : 'origin-not-trusted'
  } catch {
    return 'origin-not-trusted'
  }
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

/** 把一段 base64 产物落盘，返回本地绝对路径、file:// 地址与服务地址。 */
async function saveMedia(base64, extension, directory, { maxFiles = 400 } = {}) {
  await mkdir(directory, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const name = `media-${stamp}-${Math.random().toString(36).slice(2, 8)}.${extension}`
  const path = join(directory, name)
  await writeFile(path, Buffer.from(base64, 'base64'))
  // 目录只留最近的一批，避免长期使用时无限堆积。
  try {
    const entries = await Promise.all(
      (await readdir(directory)).map(async entry => {
        const full = join(directory, entry)
        const info = await stat(full).catch(() => undefined)
        return info === undefined ? undefined : { full, at: info.mtimeMs }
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
    tts: 'DASHSCOPE_API_KEY、SPEECH_API_KEY（或 SPEECH_APP_ID + SPEECH_ACCESS_TOKEN）、MINIMAX_API_KEY 任一',
    voiceClone: 'DASHSCOPE_API_KEY、SPEECH_API_KEY（或 SPEECH_APP_ID + SPEECH_ACCESS_TOKEN）、MINIMAX_API_KEY 任一',
  }[capability]
  return `还没有任何服务商配好这项能力要用的 Key（需要 ${need}）。请让用户在设置的「多媒体生成」页里填。`
}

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
      return { directory, disabledModels, customModels }
    } catch {
      return { directory: DEFAULT_MEDIA_DIR, disabledModels: [], customModels: [] }
    }
  }

  /**
   * 写设置。
   *
   * 只覆盖调用方明确给出的字段：改存储目录不该顺手把模型开关清空，反之亦然。
   * 目录会先解析成绝对路径并试写一次，避免存一个下次启动落不到这儿的相对路径。
   */
  async function writeSettings(patch) {
    const current = await readSettings()
    const next = { ...current, ...patch }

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
    }, null, 2), 'utf8')
    return next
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
   * 拿不到 userQuestions（或调用方不是 live root agent，比如子智能体）时返回
   * undefined，由调用方退回「列出候选、让 Agent 用默认值」的路径。
   */
  async function askModel(capability, providerId, exec) {
    const questions = ctx.get('userQuestions')
    const agent = exec?.agent
    if (questions === undefined || agent === undefined) return undefined

    // 只列「生效中」的模型：用户在设置里关掉的，不该出现在选择框里。
    const catalog = (await effectiveCatalog())[providerId]?.[capability] ?? []
    if (catalog.length === 0) return undefined
    const options = catalog
      .filter(entry => entry.id !== '')
      .map(entry => ({
        label: `${entry.label}（${entry.id}）`,
        description: entry.note ?? '',
      }))
    if (options.length === 0) return undefined

    try {
      const answer = await questions.ask({
        agent,
        signal: exec.signal,
        questions: [{
          id: 'model',
          header: `选模型 · ${providers[providerId].label}`,
          question: `用哪个模型做${capabilityLabel(capability)}？`,
          options,
        }],
      })
      const picked = answer?.answers?.find(item => item.id === 'model')
      // custom 是用户自己敲的模型名，优先级高于按钮选择。
      const text = (picked?.custom ?? picked?.selected?.[0] ?? '').trim()
      if (text === '') return undefined
      // 按钮的 label 里带着 (model-id)，把它抠出来；用户直接敲 id 也能用。
      const bracketed = /[（(]([^）)]+)[）)]\s*$/.exec(text)
      return bracketed !== null ? bracketed[1].trim() : text
    } catch (error) {
      // 用户取消、超时、或没有应答者 —— 不阻断，交给调用方用默认模型。
      ctx.logger?.debug?.(`media-studio: 模型选择未完成（${error instanceof Error ? error.message : String(error)}）`)
      return undefined
    }
  }

  /**
   * 决定这次到底用哪个模型。
   *
   * 三种来源，优先级从高到低：调用方显式传的 model > 用户在弹框里选的 > 该能力
   * 的默认模型。前两者都会先反查服务商，避免出现「模型属于 A 家、服务商却是 B 家」。
   */
  async function resolveModel({ capability, provider: requestedProvider, model, exec }) {
    // 用户给了模型但没给服务商：按模型反查服务商（含自定义模型）。
    const inferred = model === undefined || model === '' ? undefined : await findModelProvider(model)
    const providerId = requestedProvider !== undefined && requestedProvider !== ''
      ? requestedProvider
      : (inferred ?? (await pickProvider(capability, undefined)).provider.id)

    const picked = model !== undefined && model !== '' ? model : await askModel(capability, providerId, exec)
    if (picked !== undefined && picked !== '') {
      // 关掉的模型不允许「按名字」绕过 —— 否则设置里的开关形同虚设。
      const allowed = (await effectiveCatalog())[providerId]?.[capability] ?? []
      if (!allowed.some(entry => entry.id === picked)) {
        throw new ProviderError(
          providerId,
          `模型 \`${picked}\` 在设置里被关掉了，或不属于 ${providers[providerId].label} 的${capabilityLabel(capability)}。请到设置的「多媒体生成」里打开它，或换一个模型。`,
        )
      }
      return { providerId, model: picked }
    }

    // 没有可选项时不要静默挑一个被关掉的默认值。
    const remaining = (await effectiveCatalog())[providerId]?.[capability] ?? []
    if (remaining.length === 0) {
      throw new ProviderError(
        providerId,
        `${providers[providerId].label} 的${capabilityLabel(capability)}模型在设置里全被关掉了。请先去打开至少一个。`,
      )
    }
    return { providerId, model: remaining[0].id }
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
      if (untrusted !== undefined && untrusted !== 'origin-required') {
        res.writeHead(403)
        res.end()
        return
      }
      const { directory } = await readSettings()
      const requested = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname.slice(FILES_PREFIX.length + 1) || '')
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
        '- 用户没点名服务商时也不要填 provider，工具会按已配好的 Key 自动选，并把该家的模型列给他挑。',
        '- size 按服务商不同：阿里写「宽*高」（如 1280*960），字节写档位（1K/2K/4K），MiniMax 写比例（16:9）。',
        '  不确定就留空，用各家默认值。',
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
          size: { type: 'string', description: '可选。阿里「宽*高」，字节 1K/2K/4K，MiniMax 比例（16:9）。留空用默认。' },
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
        const { providerId, model } = await resolveModel({
          capability: 'image',
          provider: args.provider,
          model: args.model,
          exec,
        })
        const { provider, keys } = await pickProvider('image', providerId)
        const params = { prompt: args.prompt, model, n: args.count }
        if (args.size !== undefined && args.size !== '') {
          if (provider.id === 'minimax') params.aspectRatio = args.size
          else params.size = args.size
        }
        if (args.reference_image !== undefined && args.reference_image !== '') {
          params.image = await inputUrl(args.reference_image)
        }
        const result = await provider.image(keys, params)
        const saved = await saveMediaFromUrl(result.url, 'png')
        // 用服务地址而不是 file://：后者在页面里会被当成外部协议拒掉，图根本显示不出来。
        const summary = [
          `![${provider.label} 生成的图片](${saved.served})`,
          '',
          `生图 · 服务商：${provider.label} · 模型：\`${result.meta?.model ?? model}\``,
        ].join('\n')
        return {
          url: result.url,
          path: saved.path,
          extraUrls: result.extraUrls ?? [],
          summary,
          hint: saved.path === ''
            ? '上游链接约 24 小时后失效，而且刚才没能取回到本地。'
            : `已保存到：${saved.path}\n\n上游链接约 24 小时后失效，本地文件长期有效。`,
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
        '- duration 秒数，各家支持范围不同（常见 5–10 秒），留空用默认。',
        '- **不要自己指定 model**：本工具会在生成前弹出选择框让用户挑模型。只有用户已明确点名某个模型时才填。',
        '- 用户没点名服务商时也不要填 provider，工具会按已配好的 Key 自动选。',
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
          duration: { type: 'integer', minimum: 2, maximum: 12, description: '可选。时长秒数，默认 5。' },
          resolution: { type: 'string', description: '可选。如 720p / 1080P，留空用默认。' },
          ratio: { type: 'string', description: '可选。画面比例，如 16:9。留空由模型决定。' },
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
        const { providerId, model } = await resolveModel({
          capability: 'video',
          provider: args.provider,
          model: args.model,
          exec,
        })
        const { provider, keys } = await pickProvider('video', providerId)
        const params = {
          prompt: args.prompt,
          model,
          duration: args.duration ?? 5,
          resolution: args.resolution,
          ratio: args.ratio,
        }
        if (args.reference_image !== undefined && args.reference_image !== '') {
          params.image = await inputUrl(args.reference_image)
        }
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
            return {
              url: snapshot.url,
              path: saved.path,
              summary: [
                `[${provider.label} 生成的视频](${saved.served})`,
                '',
                `生视频 · 服务商：${provider.label} · 模型：\`${model}\`${args.duration === undefined ? '' : ` · ${args.duration}s`}`,
              ].join('\n'),
              hint: saved.path === ''
                ? '上游链接约 24 小时后失效，而且刚才没能取回到本地。'
                : `已保存到：${saved.path}\n\n上游链接约 24 小时后失效，本地文件长期有效。`,
            }
          }
          last = snapshot.status ?? last
          if (Date.now() > deadline) {
            throw new ProviderError(provider.id, `等待出片超时（当前状态 ${last}）`, {
              detail: `任务可能仍在上游运行，taskId: ${started.taskId}`,
            })
          }
          await new Promise(resolve => setTimeout(resolve, 5000))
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
        '- voice 留空用服务商默认音色；用户点名了音色或复刻出来的音色 ID 就填这里。',
        '- **不要自己指定 model**：本工具会在合成前弹出选择框让用户挑模型。只有用户已明确点名时才填。',
        '- 用户没点名服务商时也不要填 provider，工具会按已配好的 Key 自动选。',
        '',
        '结果会落成本地音频文件，返回路径和可播放的 file:// 地址。',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', minLength: 1, description: '要朗读的文字。' },
          provider: { type: 'string', enum: PROVIDER_ORDER, description: '可选。用户点名了某家才填；留空则自动选已配好 Key 的一家。' },
          voice: { type: 'string', description: '可选。音色 ID，留空用该服务商的默认音色。' },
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
        const { providerId, model } = await resolveModel({
          capability: 'tts',
          provider: args.provider,
          model: args.model,
          exec,
        })
        const { provider, keys } = await pickProvider('tts', providerId)
        const format = args.format ?? 'mp3'
        const result = await provider.tts(keys, {
          text: args.text,
          speaker: args.voice,
          model,
          format,
          speed: args.speed,
        })
        const extension = result.mime?.includes('wav') ? 'wav' : result.mime?.includes('L16') ? 'pcm' : 'mp3'
        const saved = await saveBase64Media(result.base64, extension)
        return {
          path: saved.path,
          url: saved.served,
          mime: result.mime,
          summary: [
            `语音合成 · 服务商：${provider.label} · 模型：\`${model}\`${args.voice === undefined || args.voice === '' ? '' : ` · 音色：\`${args.voice}\``}`,
            '',
            `[点这里听或下载](${saved.served})`,
          ].join('\n'),
          hint: `共 ${args.text.length} 字，已保存到：${saved.path}`,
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
        const { providerId, model } = await resolveModel({
          capability: 'voiceClone',
          provider: args.provider,
          model: args.model,
          exec,
        })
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
