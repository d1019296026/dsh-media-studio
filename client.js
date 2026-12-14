window.__ModuleLoader__.load({
  // 这个 id 必须与 package.json 的包名完全一致：DSH 按包名核对客户端模块有没有
  // 「认领」自己的注册，写成旧名会报 "loaded without registering ... via __ModuleLoader__.load"
  // 并导致插件在设置页同步失败。
  id: '@leguandemomotou/dsh-media-studio',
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
      'defaults.title': '默认生成参数',
      'defaults.desc': '聊天里没单独指定参数时按这里执行；对话里明确提到会覆盖默认值。',
      'defaults.imageQuality': '默认生图质量',
      'defaults.imageQualityHint.aliyun': '阿里千问图像（1K=1024×1024，2K=2048×2048）；指定具体 size 时覆盖。',
      'defaults.imageQualityHint.bytedance': '字节方舟 Seedream 档位（1K / 2K / 4K）；指定具体 size 时覆盖。',
      'defaults.imageQualityHint.minimax': 'MiniMax-H3-Image 面积档位（1K / 2K / 4K，默认 2K）；指定具体 size 时覆盖。',
      'defaults.imageAspectRatio': '默认生图比例',
      'defaults.imageAspectRatioHint': 'MiniMax-H3-Image 默认画幅比例；auto 表示由模型按内容决定。',
      'defaults.aspectAuto': 'auto（由模型决定）',
      'defaults.quality.1K': '1K（更快更便宜）',
      'defaults.quality.2K': '2K（更清晰更大）',
      'defaults.quality.4K': '4K（超清）',
      'defaults.videoResolution': '默认视频清晰度',
      'defaults.videoResolutionHint': '对话里说明清晰度时会覆盖默认值。',
      'defaults.resolution.480P': '480P（最快最便宜）',
      'defaults.resolution.720P': '720P（均衡）',
      'defaults.resolution.768P': '768P（标准）',
      'defaults.resolution.1080P': '1080P（最清晰）',
      'defaults.resolution.2K': '2K（超清）',
      'defaults.ttsVoice': 'CosyVoice 各模型默认音色',
      'defaults.ttsVoice.bytedance': '默认音色（豆包语音 3.0）',
      'defaults.ttsVoiceCustom': '默认音色 ID（可选）',
      'defaults.ttsVoiceHint.bytedance': '豆包语音 3.0 的官方简体中文音色（已剔除方言与外语）；默认「娇喘女」。留空则由服务商自行决定。',
      'defaults.voiceProviderDefault': '留空（由服务商决定）',
      'defaults.voiceCustomSaved': '已保存的自定义 / 复刻音色',
      'defaults.ttsVoice.minimax': '默认音色（MiniMax）',
      'defaults.ttsVoiceHint.minimax': 'MiniMax 官方中文普通话音色（已剔除粤语与外语）；默认「温暖闺蜜」。留空则由服务商自行决定。',
      'defaults.ttsVoicePlaceholder.minimax': '留空用默认音色，或填自定义 voice_id',
      'defaults.voiceAuto': '每次生成时选择',
      'defaults.groupSystem': '系统音色',
      'defaults.groupCloned': '账号复刻音色',
      'defaults.refreshVoices': '刷新复刻音色',
      'defaults.loadingVoices': '正在拉取账号复刻音色…',
      'defaults.voicesUnconfigured': '系统音色可直接选用；配置百炼 API Key 后还可拉取各模型的账号复刻音色。',
      'defaults.voicesEmpty': '各音频模型按官方支持列表分别展示可用音色；v3.5 仅支持对应模型的复刻/设计音色。',
      'defaults.voicesHint': '每个语音模型独立保存默认音色，只展示该模型官方支持的音色；上方取消勾选模型后会同步隐藏。',
      'defaults.modelClonedOnly': '仅支持该模型的复刻/设计音色（当前账号暂无）',
      'defaults.noEnabledTts': '当前没有启用的语音合成模型，请在上方「可选模型」里勾选至少一个。',
      'defaults.save': '保存',
      'defaults.clear': '清除',
      'defaults.saved': '默认设置已保存',
      'keys.title': 'API Key',
      'keys.desc': 'Key 只写入本机凭证存储，页面、对话与日志都只看到「已配置 / 未配置」，不会回显明文。',
      'keys.save': '保存',
      'keys.clear': '清除',
      'keys.saved': '已保存',
      'keys.present': '已配置',
      'keys.absent': '未配置',
      'keys.unavailable': '当前 profile 没有可用的凭证存储，无法保存 Key。',
      'keys.scope.aliyun': '控制生图、生视频与语音合成',
      'keys.scope.bytedance': '方舟控制生图与生视频；豆包语音控制语音合成',
      'keys.scope.minimax': '控制全部四项能力',
      'keys.label.dashscopeApiKey': '百炼 API Key',
      'keys.label.arkApiKey': '方舟 API Key',
      'keys.label.speechApiKey': '豆包语音 API Key',
      'keys.label.minimaxApiKey': 'MiniMax API Key',
      'keys.hint.dashscopeApiKey': '百炼控制台的 API Key（sk- 开头）。生图、生视频、语音合成都用它。',
      'keys.hint.arkApiKey': '火山方舟控制台的 API Key。生图与生视频用它。',
      'keys.hint.speechApiKey': '豆包语音控制台的 API Key。语音合成用它。',
      'keys.hint.minimaxApiKey': 'MiniMax 控制台的 API Key。四项能力都用它。',
      'tools.title': 'Agent 能做什么',
      'tools.desc': '这三个工具已经挂在当前会话上，直接用中文说出来就行，不必记工具名。',
      'tools.image.name': '生成图片',
      'tools.image.example': '「用万相画一只坐在窗台上的橘猫，16:9」',
      'tools.video.name': '生成视频',
      'tools.video.example': '「用 Seedance 做一段 5 秒的海浪视频」',
      'tools.tts.name': '语音合成',
      'tools.tts.example': '「把这段话用字节的音色念出来」',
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
      'defaults.title': 'Generation defaults',
      'defaults.desc': 'Used when chat requests do not specify parameters; explicit values in chat always override.',
      'defaults.imageQuality': 'Default image quality',
      'defaults.imageQualityHint.aliyun': 'Qwen-Image tier (1K=1024×1024, 2K=2048×2048); overridden when an explicit size is given.',
      'defaults.imageQualityHint.bytedance': 'ByteDance Seedream tier (1K / 2K / 4K); overridden when an explicit size is given.',
      'defaults.imageQualityHint.minimax': 'MiniMax-H3-Image area tier (1K / 2K / 4K, default 2K); overridden when an explicit size is given.',
      'defaults.imageAspectRatio': 'Default aspect ratio',
      'defaults.imageAspectRatioHint': 'MiniMax-H3-Image default aspect ratio; "auto" lets the model decide from the prompt.',
      'defaults.aspectAuto': 'auto (model decides)',
      'defaults.quality.1K': '1K (faster, cheaper)',
      'defaults.quality.2K': '2K (sharper, larger)',
      'defaults.quality.4K': '4K (ultra HD)',
      'defaults.videoResolution': 'Default video resolution',
      'defaults.videoResolutionHint': 'Overridden when a resolution is specified in chat.',
      'defaults.resolution.480P': '480P (fastest, cheapest)',
      'defaults.resolution.720P': '720P (balanced)',
      'defaults.resolution.768P': '768P (standard)',
      'defaults.resolution.1080P': '1080P (sharpest)',
      'defaults.resolution.2K': '2K (ultra sharp)',
      'defaults.ttsVoice': 'Default CosyVoice voice per model',
      'defaults.ttsVoice.bytedance': 'Default voice (Doubao Speech 3.0)',
      'defaults.ttsVoiceCustom': 'Default voice ID (optional)',
      'defaults.ttsVoiceHint.bytedance': 'Official Simplified Chinese voices of Doubao Speech 3.0 (dialects and foreign languages excluded); defaults to "Jiaochuannv". Leave empty to let the provider decide.',
      'defaults.voiceProviderDefault': 'Leave empty (provider decides)',
      'defaults.voiceCustomSaved': 'Saved custom / cloned voice',
      'defaults.ttsVoice.minimax': 'Default voice (MiniMax)',
      'defaults.ttsVoiceHint.minimax': 'Official Mandarin Chinese voices of MiniMax (Cantonese and foreign languages excluded); defaults to "Warm Bestie". Leave empty to let the provider decide.',
      'defaults.ttsVoicePlaceholder.minimax': 'Leave empty for the default voice, or enter voice_id',
      'defaults.voiceAuto': 'Ask every time',
      'defaults.groupSystem': 'System voices',
      'defaults.groupCloned': 'Account cloned voices',
      'defaults.refreshVoices': 'Refresh cloned voices',
      'defaults.loadingVoices': 'Loading account cloned voices…',
      'defaults.voicesUnconfigured': 'System voices are ready to use; configure a Bailian API key to also load cloned voices per model.',
      'defaults.voicesEmpty': 'Each speech model lists only its supported voices; v3.5 models only support cloned/designed voices for that model.',
      'defaults.voicesHint': 'Each speech model saves its own default voice and only shows compatible voices; unchecking a model above hides its row.',
      'defaults.modelClonedOnly': 'Only cloned/designed voices for this model are supported (none found yet)',
      'defaults.noEnabledTts': 'No speech models are enabled; check at least one in Available models above.',
      'defaults.save': 'Save',
      'defaults.clear': 'Clear',
      'defaults.saved': 'Defaults saved',
      'keys.title': 'API keys',
      'keys.desc': 'Keys go straight into this machine\u2019s credential store. The page, the conversation and the logs only ever see configured or not.',
      'keys.save': 'Save',
      'keys.clear': 'Clear',
      'keys.saved': 'Saved',
      'keys.present': 'Configured',
      'keys.absent': 'Not configured',
      'keys.unavailable': 'This profile has no credential store, so keys cannot be saved.',
      'keys.scope.aliyun': 'Controls image, video and speech',
      'keys.scope.bytedance': 'Ark controls image and video; Doubao speech controls speech',
      'keys.scope.minimax': 'Controls all four capabilities',
      'keys.label.dashscopeApiKey': 'Bailian API key',
      'keys.label.arkApiKey': 'Ark API key',
      'keys.label.speechApiKey': 'Doubao speech API key',
      'keys.label.minimaxApiKey': 'MiniMax API key',
      'keys.hint.dashscopeApiKey': 'The API key from the Bailian console (starts with sk-). Used by image, video and speech.',
      'keys.hint.arkApiKey': 'The API key from the Volcengine Ark console. Used for image and video.',
      'keys.hint.speechApiKey': 'The API key from the Doubao speech console. Used for speech.',
      'keys.hint.minimaxApiKey': 'The API key from the MiniMax console. All four capabilities use it.',
      'tools.title': 'What the agent can do',
      'tools.desc': 'These three tools are already mounted for this session. Just ask in plain language; you never need the tool name.',
      'tools.image.name': 'Generate an image',
      'tools.image.example': '"Draw an orange cat on a windowsill with Wanxiang, 16:9"',
      'tools.video.name': 'Generate a video',
      'tools.video.example': '"Make a 5-second ocean wave clip with Seedance"',
      'tools.tts.name': 'Text to speech',
      'tools.tts.example': '"Read this text aloud with a ByteDance voice"',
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
.dms-defaultBox{border-top:1px dashed var(--dsw-alias-border-l2);padding-top:10px;margin-top:2px;display:flex;flex-direction:column;gap:8px}
.dms-defaultHead{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.dms-defaultTitle{font-size:12px;line-height:18px;font-weight:500}
.dms-defaultGrid{display:flex;flex-direction:column;gap:10px}
.dms-defaultRow{display:flex;flex-direction:column;gap:4px}
.dms-defaultLabel{font-size:12px;line-height:18px;font-weight:500}
.dms-defaultControl{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.dms-voiceSection{display:flex;flex-direction:column;gap:8px;padding-top:6px;border-top:1px dashed var(--dsw-alias-border-l2)}
.dms-voiceHead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dms-voiceModelHead{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}
.dms-select{box-sizing:border-box;flex:0 1 280px;min-width:160px;max-width:100%;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;padding:6px 9px;cursor:pointer}
.dms-select:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.dms-select:disabled{opacity:.5;cursor:not-allowed}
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

    function ProviderCard({ t, provider, drafts, busyField, onSave, notice, builtin, custom, disabled, enabledModels, modelBusy, onToggle, onRemove, onAdd, defaults, systemVoices, bytedanceSystemVoices, minimaxSystemVoices, onDefaultsChanged }) {
      const [modelsOpen, setModelsOpen] = useState(true)
      const anyReady = Object.values(provider.configured ?? {}).some(value => value === true)

      return h('section', { className: 'dms-card' },
        h('div', { className: 'dms-cardHead' },
          h('h3', { className: 'dms-cardTitle' }, provider.label),
          h('span', { className: `dms-badge${anyReady ? ' dms-badgeOn' : ''}` },
            anyReady ? t('common.ready') : t('common.notConfigured'))),
        h('p', { className: 'dms-hint' }, t(`keys.scope.${provider.id}`)),
        h(CapabilityChips, { t, configured: provider.configured }),

        h('details', {
          className: 'dms-modelBox',
          open: modelsOpen,
          onToggle: event => setModelsOpen(event.currentTarget.open),
        },
          h('summary', { className: 'dms-modelSummary' }, t('models.title'), h('span', { className: 'dms-hint' }, t('models.desc'))),
          Object.keys(builtin ?? {}).length === 0 ? null : h('div', { className: 'dms-modelGroups' },
            ['image', 'video', 'tts'].map(capability => h(ModelSection, {
              key: capability,
              t, providerId: provider.id, capability,
              builtin: builtin?.[capability], custom, disabled, busy: modelBusy,
              onToggle, onRemove,
            }))),
          h(AddModelForm, { t, providerId: provider.id, onAdd })),

        h(ProviderDefaults, {
          t,
          provider,
          defaults,
          enabledModels,
          systemVoices,
          bytedanceSystemVoices,
          minimaxSystemVoices,
          onChanged: onDefaultsChanged,
        }),
        provider.keyFields.map(field => {
          const inputId = `dms-key-${field.field}`
          const hintId = `${inputId}-hint`
          const value = drafts?.[field.field] ?? ''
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

    /** 每家服务商各自的出厂默认音色（与服务端 DEFAULT_GENERATION 保持一致，仅用于下拉框标注「默认」）。 */
    const BYTEDANCE_DEFAULT_VOICE = 'multi_female_jiaochuannv_v3_uranus_bigtts'
    const MINIMAX_DEFAULT_VOICE = 'Chinese (Mandarin)_Warm_Bestie'

    /** 每家服务商各自的默认生成参数区块，嵌在对应的 ProviderCard 内部。 */
    function ProviderDefaults({ t, provider, defaults, enabledModels, systemVoices, bytedanceSystemVoices, minimaxSystemVoices, onChanged }) {
      const providerId = provider.id
      const aliyunTtsReady = providerId === 'aliyun' && provider.configured?.tts === true
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState()
      const [voices, setVoices] = useState([])
      const [voicesConfigured, setVoicesConfigured] = useState(false)
      const [voicesLoading, setVoicesLoading] = useState(false)
      const [voicesError, setVoicesError] = useState()

      const loadVoices = useCallback(async () => {
        setVoicesLoading(true)
        setVoicesError(undefined)
        try {
          const payload = await call('/voices')
          setVoicesConfigured(payload?.configured === true)
          setVoices(Array.isArray(payload?.voices) ? payload.voices : [])
        } catch (failure) {
          setVoicesError(failure.message)
        } finally {
          setVoicesLoading(false)
        }
      }, [])

      useEffect(() => {
        if (providerId !== 'aliyun') return
        if (aliyunTtsReady) {
          loadVoices()
        } else {
          setVoices([])
          setVoicesConfigured(false)
          setVoicesError(undefined)
        }
      }, [providerId, aliyunTtsReady, loadVoices])

      const save = async (field, value) => {
        setBusy(true)
        setNotice(undefined)
        try {
          const next = await call('/defaults', { provider: providerId, [field]: value })
          onChanged(next)
          setNotice({ ok: true, text: t('defaults.saved') })
        } catch (failure) {
          setNotice({ ok: false, text: failure.message })
        } finally {
          setBusy(false)
        }
      }

      const saveModelVoice = (modelId, value) => save('ttsVoices', { [modelId]: value })

      const idPrefix = `dms-default-${providerId}`

      // 按场景分组必须在组件顶部无条件调用：放在 if 分支里会让 hook 数量随 providerId 变化，
      // 一旦 providerId 切换就直接抛 "Rendered more hooks than during the previous render"。
      const groupByScene = useCallback(list => {
        const map = new Map()
        for (const voice of list) {
          const scene = voice.scene || '其他'
          if (!map.has(scene)) map.set(scene, [])
          map.get(scene).push(voice)
        }
        return [...map.entries()]
      }, [])
      const bytedanceVoiceList = Array.isArray(bytedanceSystemVoices) ? bytedanceSystemVoices : []
      const minimaxVoiceList = Array.isArray(minimaxSystemVoices) ? minimaxSystemVoices : []
      const bytedanceVoiceGroups = useMemo(() => groupByScene(bytedanceVoiceList), [groupByScene, bytedanceVoiceList])
      const minimaxVoiceGroups = useMemo(() => groupByScene(minimaxVoiceList), [groupByScene, minimaxVoiceList])

      if (providerId === 'aliyun') {
        const cur = defaults ?? {
          imageQuality: '1K',
          videoResolution: '1080P',
          ttsVoices: { 'cosyvoice-v3-flash': 'longqiang_v3', 'cosyvoice-v3-plus': 'longanyang' },
        }
        const voiceMap = cur.ttsVoices ?? {}
        const sysList = Array.isArray(systemVoices) ? systemVoices : []
        const ttsModels = Array.isArray(enabledModels?.tts) ? enabledModels.tts : []

        let voiceHint
        if (!aliyunTtsReady && !voicesConfigured) {
          voiceHint = t('defaults.voicesUnconfigured')
        } else if (voicesLoading) {
          voiceHint = t('defaults.loadingVoices')
        } else if (voicesError === undefined && voicesConfigured && voices.length === 0) {
          voiceHint = t('defaults.voicesEmpty')
        } else {
          voiceHint = t('defaults.voicesHint')
        }

        const renderModelVoiceOptions = (modelId, savedVoice) => {
          const compatibleSys = sysList.filter(v => Array.isArray(v.models) && v.models.includes(modelId))
          const compatibleCloned = voices.filter(v => v.targetModel === modelId)
          const hasSaved = savedVoice === ''
            || compatibleSys.some(v => v.id === savedVoice)
            || compatibleCloned.some(v => v.id === savedVoice)

          let sysNodes = null
          if (compatibleSys.length > 0 && compatibleSys.length <= 5) {
            sysNodes = h('optgroup', { label: t('defaults.groupSystem') },
              compatibleSys.map(voice => h('option', { key: voice.id, value: voice.id },
                `${voice.label} (${voice.id})`)))
          } else if (compatibleSys.length > 5) {
            const byScene = new Map()
            for (const voice of compatibleSys) {
              const scene = voice.scene || '其他'
              if (!byScene.has(scene)) byScene.set(scene, [])
              byScene.get(scene).push(voice)
            }
            sysNodes = [...byScene.entries()].map(([scene, items]) => h('optgroup', { key: scene, label: scene },
              items.map(voice => h('option', { key: voice.id, value: voice.id },
                `${voice.label} (${voice.id})${voice.id === 'longqiang_v3' ? ` · ${t('models.default')}` : ''}`))))
          }

          return {
            compatibleSys,
            compatibleCloned,
            nodes: [
              h('option', { key: '__auto__', value: '' }, t('defaults.voiceAuto')),
              !hasSaved ? h('option', { key: '__saved__', value: savedVoice }, savedVoice) : null,
              sysNodes,
              compatibleCloned.length > 0
                ? h('optgroup', { key: '__cloned__', label: t('defaults.groupCloned') },
                  compatibleCloned.map(voice => h('option', { key: voice.id, value: voice.id }, voice.id)))
                : null,
            ],
          }
        }

        return h('div', { className: 'dms-defaultBox' },
          h('div', { className: 'dms-defaultHead' },
            h('span', { className: 'dms-defaultTitle' }, t('defaults.title')),
            h('span', { className: 'dms-hint' }, t('defaults.desc'))),
          h('div', { className: 'dms-defaultGrid' },
            h('div', { className: 'dms-defaultRow' },
              h('label', { className: 'dms-defaultLabel', htmlFor: `${idPrefix}-image-quality` }, t('defaults.imageQuality')),
              h('div', { className: 'dms-defaultControl' },
                h('select', {
                  id: `${idPrefix}-image-quality`,
                  className: 'dms-select',
                  value: cur.imageQuality ?? '1K',
                  disabled: busy,
                  onChange: event => save('imageQuality', event.target.value),
                },
                h('option', { value: '1K' }, t('defaults.quality.1K')),
                h('option', { value: '2K' }, t('defaults.quality.2K')))),
              h('span', { className: 'dms-hint' }, t('defaults.imageQualityHint.aliyun'))),
            h('div', { className: 'dms-defaultRow' },
              h('label', { className: 'dms-defaultLabel', htmlFor: `${idPrefix}-video-resolution` }, t('defaults.videoResolution')),
              h('div', { className: 'dms-defaultControl' },
                h('select', {
                  id: `${idPrefix}-video-resolution`,
                  className: 'dms-select',
                  value: cur.videoResolution ?? '1080P',
                  disabled: busy,
                  onChange: event => save('videoResolution', event.target.value),
                },
                h('option', { value: '480P' }, t('defaults.resolution.480P')),
                h('option', { value: '720P' }, t('defaults.resolution.720P')),
                h('option', { value: '1080P' }, t('defaults.resolution.1080P')))),
              h('span', { className: 'dms-hint' }, t('defaults.videoResolutionHint'))),
            h('div', { className: 'dms-voiceSection' },
              h('div', { className: 'dms-voiceHead' },
                h('span', { className: 'dms-defaultLabel' }, t('defaults.ttsVoice')),
                h('button', {
                  type: 'button',
                  className: 'dms-btn dms-btnSmall',
                  disabled: busy || voicesLoading || !aliyunTtsReady,
                  onClick: loadVoices,
                }, t('defaults.refreshVoices'))),
              ttsModels.length === 0
                ? h('span', { className: 'dms-hint' }, t('defaults.noEnabledTts'))
                : ttsModels.map(entry => {
                  const savedVoice = voiceMap[entry.id] ?? ''
                  const { compatibleSys, compatibleCloned, nodes } = renderModelVoiceOptions(entry.id, savedVoice)
                  const selectId = `${idPrefix}-voice-${entry.id}`
                  return h('div', { key: entry.id, className: 'dms-defaultRow' },
                    h('div', { className: 'dms-voiceModelHead' },
                      h('label', { className: 'dms-defaultLabel', htmlFor: selectId }, entry.label),
                      h('code', { className: 'dms-modelId' }, entry.id)),
                    h('div', { className: 'dms-defaultControl' },
                      h('select', {
                        id: selectId,
                        className: 'dms-select',
                        value: savedVoice,
                        disabled: busy,
                        onChange: event => saveModelVoice(entry.id, event.target.value),
                      }, nodes)),
                    compatibleSys.length === 0 && compatibleCloned.length === 0 && savedVoice === ''
                      ? h('span', { className: 'dms-hint' }, t('defaults.modelClonedOnly'))
                      : null)
                }),
              voicesError === undefined ? null : h('div', { className: 'dms-alert', role: 'alert' }, voicesError),
              h('span', { className: 'dms-hint' }, voiceHint))),
          notice === undefined ? null : notice.ok
            ? h('span', { className: 'dms-hint' }, notice.text)
            : h('div', { className: 'dms-alert', role: 'alert' }, notice.text))
      }

      if (providerId === 'bytedance') {
        const cur = defaults ?? { imageQuality: '2K', videoResolution: '720P', ttsVoice: '' }
        // 服务端把「用户主动留空」存成 __provider__ 哨兵（用于和旧版遗留空串区分），下拉框里显示为空。
        const rawVoice = cur.ttsVoice ?? ''
        const savedVoice = rawVoice === '__provider__' ? '' : rawVoice
        // 音色分组已在组件顶部算好（bytedanceVoiceGroups）；复刻槽位 / 自定义 ID 走「已保存」兜底项。
        return h('div', { className: 'dms-defaultBox' },
          h('div', { className: 'dms-defaultHead' },
            h('span', { className: 'dms-defaultTitle' }, t('defaults.title')),
            h('span', { className: 'dms-hint' }, t('defaults.desc'))),
          h('div', { className: 'dms-defaultGrid' },
            h('div', { className: 'dms-defaultRow' },
              h('label', { className: 'dms-defaultLabel', htmlFor: `${idPrefix}-image-quality` }, t('defaults.imageQuality')),
              h('div', { className: 'dms-defaultControl' },
                h('select', {
                  id: `${idPrefix}-image-quality`,
                  className: 'dms-select',
                  value: cur.imageQuality ?? '2K',
                  disabled: busy,
                  onChange: event => save('imageQuality', event.target.value),
                },
                h('option', { value: '1K' }, t('defaults.quality.1K')),
                h('option', { value: '2K' }, t('defaults.quality.2K')),
                h('option', { value: '4K' }, t('defaults.quality.4K')))),
              h('span', { className: 'dms-hint' }, t('defaults.imageQualityHint.bytedance'))),
            h('div', { className: 'dms-defaultRow' },
              h('label', { className: 'dms-defaultLabel', htmlFor: `${idPrefix}-video-resolution` }, t('defaults.videoResolution')),
              h('div', { className: 'dms-defaultControl' },
                h('select', {
                  id: `${idPrefix}-video-resolution`,
                  className: 'dms-select',
                  value: cur.videoResolution ?? '720P',
                  disabled: busy,
                  onChange: event => save('videoResolution', event.target.value),
                },
                h('option', { value: '480P' }, t('defaults.resolution.480P')),
                h('option', { value: '720P' }, t('defaults.resolution.720P')),
                h('option', { value: '1080P' }, t('defaults.resolution.1080P')))),
              h('span', { className: 'dms-hint' }, t('defaults.videoResolutionHint'))),
            h('div', { className: 'dms-defaultRow' },
              h('label', { className: 'dms-defaultLabel', htmlFor: `${idPrefix}-tts-voice` }, t('defaults.ttsVoice.bytedance')),
              h('div', { className: 'dms-defaultControl' },
                h('select', {
                  id: `${idPrefix}-tts-voice`,
                  className: 'dms-select',
                  value: savedVoice,
                  disabled: busy,
                  onChange: event => save('ttsVoice', event.target.value),
                },
                  h('option', { key: '__auto__', value: '' }, t('defaults.voiceProviderDefault')),
                  // 已保存但不在官方简体列表里的值（复刻槽位 S_xxx / 自定义 ID）仍要可见、可保留。
                  savedVoice !== '' && !bytedanceVoiceList.some(v => v.id === savedVoice)
                    ? h('option', { key: '__saved__', value: savedVoice }, `${savedVoice} · ${t('defaults.voiceCustomSaved')}`)
                    : null,
                  bytedanceVoiceGroups.map(([scene, items]) => h('optgroup', { key: scene, label: scene },
                    items.map(voice => h('option', { key: voice.id, value: voice.id },
                      `${voice.label} (${voice.id})${voice.id === BYTEDANCE_DEFAULT_VOICE ? ` · ${t('models.default')}` : ''}`))))),
                savedVoice !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'dms-btn dms-btnSmall',
                    disabled: busy,
                    onClick: () => save('ttsVoice', ''),
                  }, t('defaults.clear'))
                  : null),
              h('span', { className: 'dms-hint' }, t('defaults.ttsVoiceHint.bytedance')))),
          notice === undefined ? null : notice.ok
            ? h('span', { className: 'dms-hint' }, notice.text)
            : h('div', { className: 'dms-alert', role: 'alert' }, notice.text))
      }

      if (providerId === 'minimax') {
        const cur = defaults ?? { imageAspectRatio: 'auto', videoResolution: '2K', ttsVoice: '' }
        // 服务端把「用户主动留空」存成 __provider__ 哨兵，下拉框里显示为空。
        const rawVoice = cur.ttsVoice ?? ''
        const savedVoice = rawVoice === '__provider__' ? '' : rawVoice
        // 音色分组已在组件顶部算好（minimaxVoiceGroups）。
        return h('div', { className: 'dms-defaultBox' },
          h('div', { className: 'dms-defaultHead' },
            h('span', { className: 'dms-defaultTitle' }, t('defaults.title')),
            h('span', { className: 'dms-hint' }, t('defaults.desc'))),
          h('div', { className: 'dms-defaultGrid' },
            h('div', { className: 'dms-defaultRow' },
              h('label', { className: 'dms-defaultLabel', htmlFor: `${idPrefix}-image-aspect` }, t('defaults.imageAspectRatio')),
              h('div', { className: 'dms-defaultControl' },
                h('select', {
                  id: `${idPrefix}-image-aspect`,
                  className: 'dms-select',
                  value: cur.imageAspectRatio ?? 'auto',
                  disabled: busy,
                  onChange: event => save('imageAspectRatio', event.target.value),
                },
                ['auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'].map(ratio =>
                  h('option', { key: ratio, value: ratio }, ratio === 'auto' ? t('defaults.aspectAuto') : ratio)))),
              h('span', { className: 'dms-hint' }, t('defaults.imageAspectRatioHint'))),
            h('div', { className: 'dms-defaultRow' },
              h('label', { className: 'dms-defaultLabel', htmlFor: `${idPrefix}-image-quality` }, t('defaults.imageQuality')),
              h('div', { className: 'dms-defaultControl' },
                h('select', {
                  id: `${idPrefix}-image-quality`,
                  className: 'dms-select',
                  value: cur.imageQuality ?? '2K',
                  disabled: busy,
                  onChange: event => save('imageQuality', event.target.value),
                },
                h('option', { value: '1K' }, t('defaults.quality.1K')),
                h('option', { value: '2K' }, t('defaults.quality.2K')),
                h('option', { value: '4K' }, t('defaults.quality.4K')))),
              h('span', { className: 'dms-hint' }, t('defaults.imageQualityHint.minimax'))),
            h('div', { className: 'dms-defaultRow' },
              h('label', { className: 'dms-defaultLabel', htmlFor: `${idPrefix}-video-resolution` }, t('defaults.videoResolution')),
              h('div', { className: 'dms-defaultControl' },
                h('select', {
                  id: `${idPrefix}-video-resolution`,
                  className: 'dms-select',
                  value: cur.videoResolution ?? '2K',
                  disabled: busy,
                  onChange: event => save('videoResolution', event.target.value),
                },
                h('option', { value: '768P' }, t('defaults.resolution.768P')),
                h('option', { value: '2K' }, t('defaults.resolution.2K')))),
              h('span', { className: 'dms-hint' }, t('defaults.videoResolutionHint'))),
            h('div', { className: 'dms-defaultRow' },
              h('label', { className: 'dms-defaultLabel', htmlFor: `${idPrefix}-tts-voice` }, t('defaults.ttsVoice.minimax')),
              h('div', { className: 'dms-defaultControl' },
                h('select', {
                  id: `${idPrefix}-tts-voice`,
                  className: 'dms-select',
                  value: savedVoice,
                  disabled: busy,
                  onChange: event => save('ttsVoice', event.target.value),
                },
                  h('option', { key: '__auto__', value: '' }, t('defaults.voiceProviderDefault')),
                  // 已保存但不在官方简体列表里的值（自定义 / 复刻音色）仍要可见、可保留。
                  savedVoice !== '' && !minimaxVoiceList.some(v => v.id === savedVoice)
                    ? h('option', { key: '__saved__', value: savedVoice }, `${savedVoice} · ${t('defaults.voiceCustomSaved')}`)
                    : null,
                  minimaxVoiceGroups.map(([scene, items]) => h('optgroup', { key: scene, label: scene },
                    items.map(voice => h('option', { key: voice.id, value: voice.id },
                      `${voice.label} (${voice.id})${voice.id === MINIMAX_DEFAULT_VOICE ? ` · ${t('models.default')}` : ''}`))))),
                savedVoice !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'dms-btn dms-btnSmall',
                    disabled: busy,
                    onClick: () => save('ttsVoice', ''),
                  }, t('defaults.clear'))
                  : null),
              h('span', { className: 'dms-hint' }, t('defaults.ttsVoiceHint.minimax')))),
          notice === undefined ? null : notice.ok
            ? h('span', { className: 'dms-hint' }, notice.text)
            : h('div', { className: 'dms-alert', role: 'alert' }, notice.text))
      }

      return null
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
          ['image', 'video', 'tts'].map(cap => h('option', { key: cap, value: cap }, t(`capability.${cap}`)))),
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
          setNotice({ field, text: t('keys.saved') })
        } catch (failure) {
          setNotice({ field, text: failure.message })
        } finally {
          setBusyField(undefined)
        }
      }, [t, applyStatus])

      const saveFace = useMemo(() => ({ draft, commit }), [draft, commit])

      const tools = useMemo(() => ([
        { key: 'image', name: t('tools.image.name'), example: t('tools.image.example') },
        { key: 'video', name: t('tools.video.name'), example: t('tools.video.example') },
        { key: 'tts', name: t('tools.tts.name'), example: t('tools.tts.example') },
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
          drafts,
          busyField,
          onSave: saveFace,
          builtin: status?.builtinModels?.[provider.id],
          custom: status?.customModels ?? [],
          disabled: status?.disabledModels ?? [],
          enabledModels: status?.models?.[provider.id],
          defaults: status?.defaults?.[provider.id],
          systemVoices: status?.systemVoices,
          bytedanceSystemVoices: status?.bytedanceSystemVoices,
          minimaxSystemVoices: status?.minimaxSystemVoices,
          onDefaultsChanged: applyStatus,
          modelBusy,
          onToggle: toggleModel,
          onRemove: removeModel,
          onAdd: addModel,
          notice: notice?.field !== undefined && provider.keyFields.some(field => field.field === notice.field)
            ? notice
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
