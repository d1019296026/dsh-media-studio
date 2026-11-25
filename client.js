window.__ModuleLoader__.load({
  id: 'dsh-media-studio',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useState } = React

    const API = '/media-studio/api'
    const NS = 'media-studio'
    const SECTION_ID = 'media-studio'

    // ---------------------------------------------------------------------
    // 文案
    // ---------------------------------------------------------------------

    const zh = {
      'nav': '多媒体',
      'page.title': '多媒体生成',
      'page.subtitle': '配置阿里百炼、字节方舟与 MiniMax 的 API Key。配好之后在聊天框里直接让 Agent 画图、做视频、念文字或复刻一段声音。',
      'page.howTo': '这里只放配置。生成能力走 Agent 工具：在对话里说「用万象画一只猫」「把这段文字念成语音」即可，Agent 会调用对应服务商。',
      'providers.title': '已配置的服务商',
      'providers.desc': '只有配好 Key 的服务商才会出现在 Agent 的选择范围里。',
      'capability.image': '生图',
      'capability.video': '生视频',
      'capability.tts': '语音合成',
      'capability.voiceClone': '语音复刻',
      'models.title': '可选模型',
      'models.desc': '勾掉的模型不会出现在 Agent 的选择框里，也不能被按名字调用。',
      'models.count': '{n} 个',
      'models.default': '默认',
      'models.on': '已启用',
      'models.off': '已停用',
      'models.custom': '自定义',
      'models.remove': '删除',
      'models.enabledOf': '{on}/{total} 启用',
      'models.add': '加一个自定义模型（服务商按这张卡）',
      'models.addButton': '添加',
      'models.capability': '能力',
      'models.id': '模型 ID',
      'models.label': '显示名',
      'models.idPlaceholder': '模型 ID，如 wan2.6-t2i',
      'models.labelPlaceholder': '显示名，可选',
      'storage.title': '存储位置',
      'storage.desc': '生成的图片、视频、语音存到这里。留空用系统临时目录。',
      'storage.label': '目录',
      'storage.placeholder': '如 D:\\\\Media\\\\dsh 或 C:\\\\Users\\\\你\\\\Pictures\\\\dsh',
      'storage.save': '保存目录',
      'storage.reset': '恢复默认',
      'storage.current': '当前：',
      'storage.defaultHint': '（系统临时目录，可能被系统清理）',
      'storage.saved': '目录已保存',
      'storage.hint': '目录必须存在或可创建，并且这个账号能写入 —— 保存时会实际试写一次来确认。',
      'keys.title': 'API Key',
      'keys.desc': 'Key 只写入本机凭证存储，页面、对话与日志都只看到「已配置 / 未配置」，不会回显明文。',
      'keys.save': '保存',
      'keys.clear': '清除',
      'keys.saved': '已保存',
      'keys.present': '已配置',
      'keys.absent': '未配置',
      'keys.unavailable': '当前 profile 没有可用的凭证存储，无法保存 Key。',
      'keys.scope.aliyun': '控制生图、生视频、语音合成与声音复刻',
      'keys.scope.bytedance': '方舟控制生图与生视频；豆包语音控制语音合成与声音复刻',
      'keys.scope.minimax': '控制全部四项能力',
      'keys.label.dashscopeApiKey': '百炼 API Key',
      'keys.label.arkApiKey': '方舟 API Key',
      'keys.label.speechApiKey': '豆包语音 API Key（新版控制台）',
      'keys.label.speechAppId': '豆包语音 APPID（旧版控制台）',
      'keys.label.speechAccessToken': '豆包语音 Access Token（旧版控制台）',
      'keys.label.minimaxApiKey': 'MiniMax API Key',
      'keys.hint.dashscopeApiKey': '百炼控制台的 API Key（sk- 开头）。生图、生视频、语音合成、声音复刻都用它。',
      'keys.hint.arkApiKey': '火山方舟控制台的 API Key。生图与生视频用它。',
      'keys.hint.speechApiKey': '豆包语音新版控制台的单个 API Key。语音合成与声音复刻用它。',
      'keys.hint.speechAppId': '豆包语音旧版控制台的 APPID。与 Access Token 配对使用。',
      'keys.hint.speechAccessToken': '豆包语音旧版控制台的 Access Token。与 APPID 配对使用。',
      'keys.hint.minimaxApiKey': 'MiniMax 控制台的 API Key。四项能力都用它。',
      'tools.title': 'Agent 能做什么',
      'tools.desc': '这四个工具已经挂在当前会话上，直接用中文说出来就行，不必记工具名。',
      'tools.image.name': '生成图片',
      'tools.image.example': '「用万相画一只坐在窗台上的橘猫，16:9」',
      'tools.video.name': '生成视频',
      'tools.video.example': '「用 Seedance 做一段 5 秒的海浪视频」',
      'tools.tts.name': '语音合成',
      'tools.tts.example': '「把这段话用字节的音色念出来」',
      'tools.voice.name': '声音复刻',
      'tools.voice.example': '「用我这段录音复刻一个音色，叫 my_voice」',
      'common.refresh': '刷新状态',
      'common.retry': '重试',
      'common.running': '保存中…',
      'common.borrowed': '借用了本机已有的 {ref}',
      'common.borrowedHint': '这个值来自另一个插件配置的同类凭证，上游未必认。调用失败时请在这里填一个自己的。',
      'common.notConfigured': '尚未配置',
      'common.ready': '可用',
    }

    const en = {
      'nav': 'Media',
      'page.title': 'Media generation',
      'page.subtitle': 'Configure API keys for Alibaba Bailian, ByteDance Ark and MiniMax. Once set, ask the agent in chat to draw an image, make a video, read text aloud, or clone a voice.',
      'page.howTo': 'This page only holds configuration. Generation runs through agent tools: say "draw a cat with Wanxiang" or "read this text aloud" in the conversation and the agent calls the right provider.',
      'providers.title': 'Configured providers',
      'providers.desc': 'Only providers with a key appear in the agent\u2019s choices.',
      'capability.image': 'Image',
      'capability.video': 'Video',
      'capability.tts': 'Speech',
      'capability.voiceClone': 'Voice clone',
      'models.title': 'Available models',
      'models.desc': 'Unchecked models are hidden from the agent\u2019s chooser and cannot be called by name.',
      'models.count': '{n}',
      'models.default': 'default',
      'models.on': 'enabled',
      'models.off': 'disabled',
      'models.custom': 'custom',
      'models.remove': 'Remove',
      'models.enabledOf': '{on}/{total} enabled',
      'models.add': 'Add a custom model (uses this card\u2019s provider)',
      'models.addButton': 'Add',
      'models.capability': 'Capability',
      'models.id': 'Model id',
      'models.label': 'Display name',
      'models.idPlaceholder': 'Model id, e.g. wan2.6-t2i',
      'models.labelPlaceholder': 'Display name, optional',
      'storage.title': 'Save location',
      'storage.desc': 'Generated images, video and audio are saved here. Leave empty to use the system temp folder.',
      'storage.label': 'Folder',
      'storage.placeholder': 'e.g. D:\\\\Media\\\\dsh',
      'storage.save': 'Save folder',
      'storage.reset': 'Use default',
      'storage.current': 'Current: ',
      'storage.defaultHint': ' (system temp folder; the OS may clean it)',
      'storage.saved': 'Folder saved',
      'storage.hint': 'The folder must exist or be creatable and writable by this account. Saving writes a probe file to confirm.',
      'keys.title': 'API keys',
      'keys.desc': 'Keys go straight into this machine\u2019s credential store. The page, the conversation and the logs only ever see configured or not.',
      'keys.save': 'Save',
      'keys.clear': 'Clear',
      'keys.saved': 'Saved',
      'keys.present': 'Configured',
      'keys.absent': 'Not configured',
      'keys.unavailable': 'This profile has no credential store, so keys cannot be saved.',
      'keys.scope.aliyun': 'Controls image, video, speech and voice clone',
      'keys.scope.bytedance': 'Ark controls image and video; Doubao speech controls speech and voice clone',
      'keys.scope.minimax': 'Controls all four capabilities',
      'keys.label.dashscopeApiKey': 'Bailian API key',
      'keys.label.arkApiKey': 'Ark API key',
      'keys.label.speechApiKey': 'Doubao speech API key (new console)',
      'keys.label.speechAppId': 'Doubao speech APPID (legacy console)',
      'keys.label.speechAccessToken': 'Doubao speech access token (legacy console)',
      'keys.label.minimaxApiKey': 'MiniMax API key',
      'keys.hint.dashscopeApiKey': 'The API key from the Bailian console (starts with sk-). Used by image, video, speech and voice clone.',
      'keys.hint.arkApiKey': 'The API key from the Volcengine Ark console. Used for image and video.',
      'keys.hint.speechApiKey': 'The single API key from the new Doubao speech console. Used for speech and voice clone.',
      'keys.hint.speechAppId': 'The APPID from the legacy Doubao speech console. Pairs with the access token.',
      'keys.hint.speechAccessToken': 'The access token from the legacy Doubao speech console. Pairs with the APPID.',
      'keys.hint.minimaxApiKey': 'The API key from the MiniMax console. All four capabilities use it.',
      'tools.title': 'What the agent can do',
      'tools.desc': 'These four tools are already mounted for this session. Just ask in plain language; you never need the tool name.',
      'tools.image.name': 'Generate an image',
      'tools.image.example': '"Draw an orange cat on a windowsill with Wanxiang, 16:9"',
      'tools.video.name': 'Generate a video',
      'tools.video.example': '"Make a 5-second ocean wave clip with Seedance"',
      'tools.tts.name': 'Text to speech',
      'tools.tts.example': '"Read this text aloud with a ByteDance voice"',
      'tools.voice.name': 'Clone a voice',
      'tools.voice.example': '"Clone a voice from this recording and call it my_voice"',
      'common.refresh': 'Refresh status',
      'common.retry': 'Retry',
      'common.running': 'Saving…',
      'common.borrowed': 'Using the existing {ref} from this machine',
      'common.borrowedHint': 'This value comes from another plugin\u2019s credential of the same kind, and the provider may not accept it. Configure your own here if calls fail.',
      'common.notConfigured': 'Not configured',
      'common.ready': 'Ready',
    }

    // ---------------------------------------------------------------------
    // 样式
    // ---------------------------------------------------------------------

    const CSS = `
.dms-settings{display:flex;flex-direction:column;gap:18px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;container-type:inline-size}
.dms-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dms-title{margin:0;font-size:15px;line-height:23px;font-weight:600}
.dms-subtitle{margin:3px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;max-width:70ch}
.dms-note{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:10px 12px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dms-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:12px}
.dms-cardHead{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap}
.dms-cardTitle{margin:0;font-size:13px;line-height:20px;font-weight:600}
.dms-hint{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;margin:0}
.dms-chips{display:flex;gap:6px;flex-wrap:wrap}
.dms-chip{display:inline-flex;align-items:center;gap:4px;font-size:11px;line-height:16px;padding:1px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dms-chipOn{color:var(--dsw-alias-state-business-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 40%,transparent)}
.dms-keyRow{display:flex;flex-direction:column;gap:5px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2)}
.dms-keyRow:first-of-type{border-top:0;padding-top:0}
.dms-keyHead{display:flex;align-items:center;gap:8px;justify-content:space-between;flex-wrap:wrap}
.dms-keyName{font-size:12px;line-height:18px;font-weight:500}
.dms-keyRef{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dms-badge{display:inline-flex;align-items:center;font-size:11px;line-height:16px;padding:0 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dms-badgeOn{color:var(--dsw-alias-state-business-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 40%,transparent)}
.dms-keyControls{display:flex;gap:6px;flex-wrap:wrap}
.dms-input{box-sizing:border-box;flex:1 1 200px;min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;padding:6px 9px}
.dms-input:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.dms-btn{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;padding:6px 14px;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;text-decoration:none}
.dms-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dms-btn:disabled{opacity:.5;cursor:not-allowed}
.dms-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.dms-btnSmall{padding:2px 8px;font-size:12px}
.dms-alert{border-radius:8px;padding:8px 10px;font-size:12px;line-height:18px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 35%,transparent);color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
.dms-warn{border-radius:8px;padding:8px 10px;font-size:12px;line-height:18px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}
.dms-tools{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px}
.dms-models{display:flex;flex-direction:column;gap:6px;padding:8px 0;border-top:1px dashed var(--dsw-alias-border-l2);margin-top:2px}
.dms-modelBox{border-top:1px dashed var(--dsw-alias-border-l2);padding-top:10px;margin-top:2px}
.dms-modelSummary{cursor:pointer;font-size:12px;line-height:18px;font-weight:500;display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
.dms-modelSummary .dms-hint{font-weight:400}
.dms-modelGroups{display:flex;flex-direction:column;gap:10px;padding-top:8px}
.dms-modelGroup{display:flex;flex-direction:column;gap:4px}
.dms-modelGroupHead{display:flex;align-items:baseline;gap:8px}
.dms-modelCount{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dms-modelItem{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:2px 0 2px 4px;min-width:0}
.dms-modelToggle{display:flex;align-items:center;gap:6px;cursor:pointer;min-width:0;flex:0 1 auto}
.dms-modelToggle input{cursor:pointer;flex:none}
.dms-modelLabel{font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.dms-modelCustom{font-size:10px;line-height:14px;padding:0 5px;border-radius:4px;background:var(--dsw-alias-markdown-tag,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-label-tertiary)}
.dms-modelId{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dms-modelNote{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);flex:1 1 140px;min-width:0}
.dms-addModel{display:flex;flex-direction:column;gap:6px;padding-top:10px;margin-top:4px;border-top:1px dashed var(--dsw-alias-border-l2)}
.dms-addRow{display:flex;gap:6px;flex-wrap:wrap}
.dms-addRow .dms-select,.dms-addRow .dms-input{flex:1 1 120px;min-width:0;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;padding:4px 8px}
.dms-addRow .dms-addCap{flex:0 0 96px}
.dms-modelRow{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
.dms-modelCap{flex:0 0 60px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dms-modelList{display:flex;gap:5px;flex-wrap:wrap;flex:1 1 auto;min-width:0}
.dms-modelTag{font-size:11px;line-height:16px;padding:0 6px;border-radius:5px;background:var(--dsw-alias-markdown-tag,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dms-tool{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:4px;min-width:0}
.dms-toolName{font-size:12px;line-height:18px;font-weight:600}
.dms-toolExample{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
`
    // ---------------------------------------------------------------------
    // 数据访问
    // ---------------------------------------------------------------------

    async function call(path, body) {
      const response = await fetch(`${API}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new Error(`${response.status} ${response.statusText}`)
      }
      if (!response.ok) {
        const error = new Error(payload?.error ?? `${response.status} ${response.statusText}`)
        error.detail = payload?.detail
        throw error
      }
      return payload
    }

    // ---------------------------------------------------------------------
    // 组件
    // ---------------------------------------------------------------------

    function CapabilityChips({ t, configured }) {
      const items = [
        ['image', t('capability.image')],
        ['video', t('capability.video')],
        ['tts', t('capability.tts')],
        ['voiceClone', t('capability.voiceClone')],
      ]
      return h('div', { className: 'dms-chips' },
        items.map(([key, label]) => h('span', {
          key,
          className: `dms-chip${configured?.[key] === true ? ' dms-chipOn' : ''}`,
        }, label)))
    }

    /**
     * 一个模型的开关行。
     *
     * 关掉 = 不在 Agent 的选择框里、也不能按名字调用（Host 侧会拒）。自定义模型
     * 多一个删除按钮 —— 内置的只能关，不能删，否则下次更新又冒出来会很怪。
     */
    function ModelRow({ t, providerId, capability, entry, disabled, busy, onToggle, onRemove }) {
      const key = `${providerId}/${capability}/${entry.id}`
      return h('div', { className: 'dms-modelItem' },
        h('label', { className: 'dms-modelToggle' },
          h('input', {
            type: 'checkbox',
            checked: disabled !== true,
            disabled: busy === key,
            'aria-label': `${entry.label} ${disabled === true ? t('models.off') : t('models.on')}`,
            onChange: event => onToggle(providerId, capability, entry.id, event.target.checked),
          }),
          h('span', { className: 'dms-modelLabel' }, entry.label),
          entry.custom === true ? h('span', { className: 'dms-modelCustom' }, t('models.custom')) : null),
        h('code', { className: 'dms-modelId' }, entry.id),
        entry.note ? h('span', { className: 'dms-modelNote' }, entry.note) : null,
        entry.custom === true
          ? h('button', {
            type: 'button', className: 'dms-btn dms-btnSmall',
            disabled: busy === key,
            onClick: () => onRemove(providerId, capability, entry.id),
          }, t('models.remove'))
          : null)
    }

    /** 某服务商某能力下的模型清单：内置 + 自定义，含被关掉的那些（关掉的置灰但仍可见）。 */
    function ModelSection({ t, providerId, capability, builtin, custom, disabled, busy, onToggle, onRemove }) {
      const disabledSet = new Set(disabled ?? [])
      const rows = [
        ...(builtin ?? []).map(entry => ({ ...entry, custom: false })),
        ...(custom ?? [])
          .filter(entry => entry.provider === providerId && entry.capability === capability)
          .filter(entry => !(builtin ?? []).some(built => built.id === entry.id))
          .map(entry => ({ ...entry, custom: true })),
      ]
      if (rows.length === 0) return null
      const onCount = rows.filter(entry => !disabledSet.has(`${providerId}/${capability}/${entry.id}`)).length
      return h('div', { className: 'dms-modelGroup' },
        h('div', { className: 'dms-modelGroupHead' },
          h('span', { className: 'dms-modelCap' }, t(`capability.${capability}`)),
          h('span', { className: 'dms-modelCount' },
            t('models.enabledOf').replace('{on}', String(onCount)).replace('{total}', String(rows.length)))),
        rows.map(entry => h(ModelRow, {
          key: entry.id,
          t, providerId, capability, entry,
          disabled: disabledSet.has(`${providerId}/${capability}/${entry.id}`),
          busy, onToggle, onRemove,
        })))
    }

    function ProviderCard({ t, provider, busyField, onSave, notice, builtin, custom, disabled, modelBusy, onToggle, onRemove, onAdd }) {
      // 字节的语音两套控制台二选一：新版一个 API Key，旧版 APPID + Token。
      // 只有旧版**两个**都填了才藏起新版那一行；只填一半时三行都留着，否则
      // 用户会看到语音全灰却在密钥页找不到补救入口。
      const speechFields = provider.keyFields.filter(field => field.field.startsWith('speech'))
      const appId = speechFields.find(field => field.field === 'speechAppId')
      const accessToken = speechFields.find(field => field.field === 'speechAccessToken')
      const legacyComplete = appId?.present === true && accessToken?.present === true
      const visibleFields = provider.keyFields.filter(field => !(field.field === 'speechApiKey' && legacyComplete))
      const anyReady = Object.values(provider.configured ?? {}).some(value => value === true)

      return h('section', { className: 'dms-card' },
        h('div', { className: 'dms-cardHead' },
          h('h3', { className: 'dms-cardTitle' }, provider.label),
          h('span', { className: `dms-badge${anyReady ? ' dms-badgeOn' : ''}` },
            anyReady ? t('common.ready') : t('common.notConfigured'))),
        h('p', { className: 'dms-hint' }, t(`keys.scope.${provider.id}`)),
        h(CapabilityChips, { t, configured: provider.configured }),

        h('details', { className: 'dms-modelBox' },
          h('summary', { className: 'dms-modelSummary' }, t('models.title'), h('span', { className: 'dms-hint' }, t('models.desc'))),
          Object.keys(builtin ?? {}).length === 0 ? null : h('div', { className: 'dms-modelGroups' },
            ['image', 'video', 'tts', 'voiceClone'].map(capability => h(ModelSection, {
              key: capability,
              t, providerId: provider.id, capability,
              builtin: builtin?.[capability], custom, disabled, busy: modelBusy,
              onToggle, onRemove,
            }))),
          h(AddModelForm, { t, providerId: provider.id, onAdd })),
        visibleFields.map(field => {
          const inputId = `dms-key-${field.field}`
          const hintId = `${inputId}-hint`
          const value = notice?.drafts?.[field.field] ?? ''
          return h('div', { key: field.field, className: 'dms-keyRow' },
            h('div', { className: 'dms-keyHead' },
              h('label', { className: 'dms-keyName', htmlFor: inputId }, t(`keys.label.${field.field}`)),
              h('span', { className: `dms-badge${field.present ? ' dms-badgeOn' : ''}` },
                field.present ? t('keys.present') : t('keys.absent'))),
            h('code', { className: 'dms-keyRef' }, field.ref),
            h('span', { className: 'dms-hint', id: hintId }, t(`keys.hint.${field.field}`)),
            field.borrowed
              ? h('span', { className: 'dms-warn' },
                t('common.borrowed').replace('{ref}', field.source ?? ''), ' — ', t('common.borrowedHint'))
              : null,
            h('div', { className: 'dms-keyControls' },
              h('input', {
                className: 'dms-input',
                id: inputId,
                type: 'password',
                autoComplete: 'off',
                'aria-describedby': hintId,
                placeholder: field.present ? '••••••••' : '',
                value,
                onChange: event => onSave.draft(field.field, event.target.value),
              }),
              h('button', {
                type: 'button', className: 'dms-btn dms-btnSmall',
                disabled: busyField === field.field || value === '',
                onClick: () => onSave.commit(field.field, value),
              }, busyField === field.field ? t('common.running') : t('keys.save')),
              h('button', {
                type: 'button', className: 'dms-btn dms-btnSmall',
                disabled: busyField === field.field || !field.present,
                onClick: () => onSave.commit(field.field, ''),
              }, t('keys.clear'))),
            notice?.field === field.field
              ? h('span', { className: 'dms-hint' }, notice.text)
              : null)
        }))
    }

    /** 存储位置：留空保存即恢复默认。保存后回读 Host 的解析结果，不自己猜。 */
    function StorageCard({ t, status, onChanged }) {
      const current = status?.storage?.directory ?? ''
      const fallback = status?.defaultStorage ?? ''
      const [draft, setDraft] = useState('')
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState()

      const submit = async value => {
        setBusy(true)
        setNotice(undefined)
        try {
          const next = await call('/storage', { directory: value })
          onChanged(next)
          setDraft('')
          setNotice({ ok: true, text: t('storage.saved') })
        } catch (failure) {
          setNotice({ ok: false, text: failure.message })
        } finally {
          setBusy(false)
        }
      }

      const isDefault = current === fallback

      return h('section', { className: 'dms-card' },
        h('div', { className: 'dms-cardHead' },
          h('h3', { className: 'dms-cardTitle' }, t('storage.title'))),
        h('p', { className: 'dms-hint' }, t('storage.desc')),
        h('div', { className: 'dms-keyRow' },
          h('code', { className: 'dms-keyRef' },
            t('storage.current'), current === '' ? '—' : current,
            isDefault ? t('storage.defaultHint') : ''),
          h('div', { className: 'dms-keyControls' },
            h('input', {
              className: 'dms-input',
              type: 'text',
              spellCheck: false,
              placeholder: t('storage.placeholder'),
              'aria-label': t('storage.label'),
              value: draft,
              onChange: event => setDraft(event.target.value),
            }),
            h('button', {
              type: 'button', className: 'dms-btn dms-btnSmall',
              disabled: busy || draft.trim() === '',
              onClick: () => submit(draft.trim()),
            }, busy ? t('common.running') : t('storage.save')),
            h('button', {
              type: 'button', className: 'dms-btn dms-btnSmall',
              disabled: busy || isDefault,
              onClick: () => submit(''),
            }, t('storage.reset'))),
          h('span', { className: 'dms-hint' }, t('storage.hint')),
          notice === undefined ? null : notice.ok
            ? h('span', { className: 'dms-hint' }, notice.text)
            : h('div', { className: 'dms-alert', role: 'alert' }, notice.text)))
    }

    /** 加一个自定义模型：服务商由所在的卡片决定，这里只选能力 + 填 id。 */
    function AddModelForm({ t, providerId, onAdd }) {
      const [capability, setCapability] = useState('image')
      const [id, setId] = useState('')
      const [label, setLabel] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState()

      const submit = async event => {
        event.preventDefault()
        if (id.trim() === '') return
        setBusy(true)
        setError(undefined)
        try {
          await onAdd({ provider: providerId, capability, id: id.trim(), label: label.trim() })
          setId('')
          setLabel('')
        } catch (failure) {
          setError(failure.message)
        } finally {
          setBusy(false)
        }
      }

      return h('form', { className: 'dms-addModel', onSubmit: submit },
        h('span', { className: 'dms-hint' }, t('models.add')),
        h('div', { className: 'dms-addRow' },
          h('select', {
            className: 'dms-select dms-addCap',
            value: capability,
            'aria-label': t('models.capability'),
            onChange: event => setCapability(event.target.value),
          },
          ['image', 'video', 'tts', 'voiceClone'].map(cap => h('option', { key: cap, value: cap }, t(`capability.${cap}`)))),
          h('input', {
            className: 'dms-input',
            placeholder: t('models.idPlaceholder'),
            'aria-label': t('models.id'),
            value: id,
            onChange: event => setId(event.target.value),
          }),
          h('input', {
            className: 'dms-input',
            placeholder: t('models.labelPlaceholder'),
            'aria-label': t('models.label'),
            value: label,
            onChange: event => setLabel(event.target.value),
          }),
          h('button', {
            type: 'submit', className: 'dms-btn dms-btnSmall',
            disabled: busy || id.trim() === '',
          }, busy ? t('common.running') : t('models.addButton'))),
        error === undefined ? null : h('div', { className: 'dms-alert', role: 'alert' }, error))
    }

    function MediaSettingsPage({ t }) {
      const [status, setStatus] = useState()
      const [statusError, setStatusError] = useState()
      const [drafts, setDrafts] = useState({})
      const [busyField, setBusyField] = useState()
      const [notice, setNotice] = useState()

      const loadStatus = useCallback(() => {
        call('/status')
          .then(payload => { setStatus(payload); setStatusError(undefined) })
          .catch(failure => setStatusError(failure.message))
      }, [])

      useEffect(() => { loadStatus() }, [loadStatus])

      const draft = useCallback((field, value) => {
        setDrafts(current => ({ ...current, [field]: value }))
      }, [])

      /** 任何一次写入成功后 Host 都会回完整的 status，统一在这里吸收。 */
      const applyStatus = useCallback(next => {
        if (next !== undefined) {
          setStatus(next)
          setStatusError(undefined)
        }
      }, [])

      const [modelBusy, setModelBusy] = useState()

      /** 开关一个模型。Host 会回整份 status，所以列表立刻反映新状态。 */
      const toggleModel = useCallback(async (provider, capability, id, enabled) => {
        const key = `${provider}/${capability}/${id}`
        setModelBusy(key)
        try {
          applyStatus(await call('/models/toggle', { provider, capability, id, enabled }))
        } catch (failure) {
          setStatusError(failure.message)
        } finally {
          setModelBusy(undefined)
        }
      }, [applyStatus])

      const addModel = useCallback(async payload => {
        applyStatus(await call('/models/add', payload))
      }, [applyStatus])

      const removeModel = useCallback(async (provider, capability, id) => {
        const key = `${provider}/${capability}/${id}`
        setModelBusy(key)
        try {
          applyStatus(await call('/models/remove', { provider, capability, id }))
        } catch (failure) {
          setStatusError(failure.message)
        } finally {
          setModelBusy(undefined)
        }
      }, [applyStatus])

      const commit = useCallback(async (field, value) => {
        setBusyField(field)
        setNotice(undefined)
        try {
          const next = await call('/keys', { field, value })
          applyStatus(next)
          setDrafts(current => ({ ...current, [field]: '' }))
          setNotice({ field, text: t('keys.saved'), drafts: {} })
        } catch (failure) {
          setNotice({ field, text: failure.message })
        } finally {
          setBusyField(undefined)
        }
      }, [t, applyStatus])

      const saveFace = useMemo(() => ({ draft, commit }), [draft, commit])
      const noticeFor = useMemo(
        () => (notice === undefined ? undefined : { ...notice, drafts }),
        [notice, drafts],
      )

      const tools = useMemo(() => ([
        { key: 'image', name: t('tools.image.name'), example: t('tools.image.example') },
        { key: 'video', name: t('tools.video.name'), example: t('tools.video.example') },
        { key: 'tts', name: t('tools.tts.name'), example: t('tools.tts.example') },
        { key: 'voice', name: t('tools.voice.name'), example: t('tools.voice.example') },
      ]), [t])

      if (status !== undefined && status.credentialsAvailable === false) {
        return h('div', { className: 'dms-settings' },
          h('style', null, CSS),
          h('div', { className: 'dms-head' },
            h('div', null,
              h('h2', { className: 'dms-title' }, t('page.title')),
              h('p', { className: 'dms-subtitle' }, t('page.subtitle')))),
          h('div', { className: 'dms-warn' }, t('keys.unavailable')))
      }

      return h('div', { className: 'dms-settings' },
        h('style', null, CSS),
        h('div', { className: 'dms-head' },
          h('div', null,
            h('h2', { className: 'dms-title' }, t('page.title')),
            h('p', { className: 'dms-subtitle' }, t('page.subtitle'))),
          h('button', { type: 'button', className: 'dms-btn dms-btnSmall', onClick: loadStatus }, t('common.refresh'))),

        h('div', { className: 'dms-note' }, t('page.howTo')),

        statusError === undefined ? null : h('div', { className: 'dms-alert', role: 'alert' }, statusError,
          h('div', { style: { marginTop: 6 } },
            h('button', { type: 'button', className: 'dms-btn dms-btnSmall', onClick: loadStatus }, t('common.retry')))),

        h('section', { className: 'dms-card' },
          h('div', { className: 'dms-cardHead' },
            h('h3', { className: 'dms-cardTitle' }, t('providers.title'))),
          h('p', { className: 'dms-hint' }, t('providers.desc')),
          h('div', { className: 'dms-tools' },
            (status?.providers ?? []).map(provider => h('div', { key: provider.id, className: 'dms-tool' },
              h('span', { className: 'dms-toolName' }, provider.label),
              h(CapabilityChips, { t, configured: provider.configured }))))),

        h('section', { className: 'dms-card' },
          h('div', { className: 'dms-cardHead' },
            h('h3', { className: 'dms-cardTitle' }, t('keys.title'))),
          h('p', { className: 'dms-hint' }, t('keys.desc'))),

        h(StorageCard, { t, status, onChanged: applyStatus }),

        (status?.providers ?? []).map(provider => h(ProviderCard, {
          key: provider.id,
          t,
          provider,
          busyField,
          onSave: saveFace,
          builtin: status?.builtinModels?.[provider.id],
          custom: status?.customModels ?? [],
          disabled: status?.disabledModels ?? [],
          modelBusy,
          onToggle: toggleModel,
          onRemove: removeModel,
          onAdd: addModel,
          notice: noticeFor?.field !== undefined && provider.keyFields.some(field => field.field === noticeFor.field)
            ? noticeFor
            : undefined,
        })),

        h('section', { className: 'dms-card' },
          h('div', { className: 'dms-cardHead' },
            h('h3', { className: 'dms-cardTitle' }, t('tools.title'))),
          h('p', { className: 'dms-hint' }, t('tools.desc')),
          h('div', { className: 'dms-tools' },
            tools.map(tool => h('div', { key: tool.key, className: 'dms-tool' },
              h('span', { className: 'dms-toolName' }, tool.name),
              h('span', { className: 'dms-toolExample' }, tool.example))))))
    }

    // 设置区的导航图标：和 settings.section 用同一个 id 才会渲染。
    function StudioIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 36 36', fill: 'none',
        'aria-hidden': true, style: { display: 'block' },
      },
      h('rect', { x: 5, y: 8, width: 26, height: 20, rx: 4, stroke: 'currentColor', strokeWidth: 2.2 }),
      h('circle', { cx: 13, cy: 15.5, r: 2.6, fill: 'currentColor' }),
      h('path', { d: 'M7.5 25.5 14.5 19l4.5 4.2 3.6-3.2 5.9 5.5', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      h('path', { d: 'M28.5 6.5v4M26.5 8.5h4', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }))
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'media-studio: copy')
      const t = ctx.locale.bind(NS)

      // 设置页的一节：和 MCP、WorkBuddy 一样挂在设置导航里，不在左侧栏另开入口。
      ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: SECTION_ID,
        order: 36,
        label: () => t('nav'),
        locale: NS,
      }, MediaSettingsPage)), 'media-studio: settings section')

      // 导航图标：只有与 settings.section 同 id 才渲染。
      ctx.effect(() => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: SECTION_ID,
        locale: NS,
      }, StudioIcon)), 'media-studio: settings icon')
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
