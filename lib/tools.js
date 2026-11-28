/**
 * Agent-facing tools over the same store and generator the Settings page and
 * the composer picker use, so a model chosen in the UI is exactly the model a
 * tool call runs.
 */
import { basename } from 'node:path'
import { selectionFor } from './store.js'

/** Session id carried by a prompt-assembly scope (the Agent). */
function sessionIdOf(assemblyContext) {
  const scope = assemblyContext && assemblyContext.scope
  return scope && typeof scope.id === 'string' ? String(scope.id) : null
}

/**
 * Prompt section body: what this session picked, and the rule to follow it.
 * Kept pure (state + session id) so the self-test can assert the wording.
 */
function promptSectionText(storeLike, sessionId) {
  const state = storeLike && storeLike.state
  if (!state) return ''
  const models = modelList(storeLike, sessionId)
  if (models.length === 0) return ''
  const describe = (kind, label) => {
    const pick = effectivePick(state, sessionId, kind)
    if (!pick) return `${label}：没有可用模型`
    const explicit = sessionId ? selectionFor(state, sessionId, kind) : null
    const source = explicit === pick.model.id ? '用户在输入框选择' : '当前默认'
    return `${label}「${pick.model.name}」（${pick.provider.name}，${source}）`
  }
  const names = models.map((model) => model.name).slice(0, 8).join('、')
  return [
    '图片/视频生成已接入本机：' + names + (models.length > 8 ? ' 等' : '') + '。',
    `本会话的生成模型：${describe('image', '图片')}；${describe('video', '视频')}。`,
    '调用 media_generate 时默认不要传 model，直接使用上面用户选择的图片/视频模型；只有用户明确要求换模型时才传 model。想知道有哪些模型时调用 media_list_models。',
  ].join('\n')
}

function modelList(store, sessionId) {
  const state = store.state
  const enabled = []
  for (const provider of state.providers) {
    if (!provider.enabled) continue
    for (const model of provider.models) {
      if (model.enabled) enabled.push(model)
    }
  }
  const kindOf = (model) => (model.mediaType === 'video' ? 'video' : 'image')
  const effective = (kind) => {
    const explicit = sessionId ? selectionFor(state, sessionId, kind) : null
    const explicitModel = explicit ? enabled.find((model) => model.id === explicit && kindOf(model) === kind) : undefined
    if (explicitModel) return explicitModel.id
    const fallback = enabled.find((model) => model.id === state.defaultModelId && kindOf(model) === kind)
      || enabled.find((model) => kindOf(model) === kind)
    return fallback ? fallback.id : null
  }
  const selectedIds = { image: effective('image'), video: effective('video') }
  const models = []
  for (const provider of state.providers) {
    for (const model of provider.models) {
      if (!model.enabled || !provider.enabled) continue
      const modes = []
      if (model.comfy) {
        if (model.comfy.t2i?.workflow) modes.push('text2image')
        if (model.comfy.edit?.workflow) modes.push('edit')
        if (model.comfy.video?.workflow) modes.push('video')
      } else if (model.mediaType === 'video') {
        modes.push('video')
      } else {
        // Supplier image models are one capability: the endpoint decides
        // whether a prompt or a reference image drives the result.
        modes.push('image')
      }
      models.push({
        id: model.id,
        name: model.name,
        provider: provider.name,
        providerId: provider.id,
        kind: provider.kind,
        mediaType: model.mediaType,
        modes,
        selected: model.id === selectedIds[kindOf(model)],
      })
    }
  }
  return models
}

/** The user's explicit pick for a kind, then the matching default, then the first enabled one of that kind. */
function effectivePick(state, sessionId, kind) {
  const candidates = []
  for (const provider of state.providers) {
    if (!provider.enabled) continue
    for (const model of provider.models) {
      if (!model.enabled) continue
      if (kind && (model.mediaType === 'video' ? 'video' : 'image') !== kind) continue
      candidates.push({ provider, model })
    }
  }
  if (candidates.length === 0) return null
  const explicit = selectionFor(state, sessionId, kind || 'image')
  const preferred = explicit ? candidates.find((entry) => entry.model.id === explicit) : undefined
  if (preferred) return preferred
  const fallback = candidates.find((entry) => entry.model.id === state.defaultModelId)
  return fallback || candidates[0]
}

function pickModel(state, sessionId, kind) {
  const entry = effectivePick(state, sessionId, kind)
  if (entry) return entry
  throw new Error(kind === 'video'
    ? '还没有可用的视频模型：请先在「设置 → API 接入」里添加一个视频模型'
    : '还没有可用的图片模型：请先在「设置 → API 接入」里添加一个图片模型')
}

function resolveModel(store, { modelRef, sessionId, kind }) {
  const state = store.state
  const candidates = []
  for (const provider of state.providers) {
    if (!provider.enabled) continue
    for (const model of provider.models) {
      if (!model.enabled) continue
      candidates.push({ provider, model })
    }
  }
  if (candidates.length === 0) throw new Error('还没有可用的模型：请先在「设置 → API 接入」里添加供应商和模型')

  const ref = typeof modelRef === 'string' ? modelRef.trim() : ''
  if (ref !== '') {
    const lower = ref.toLowerCase()
    const exact = candidates.find((entry) => entry.model.id === ref)
    if (exact) return exact
    const byName = candidates.find((entry) => entry.model.name.toLowerCase() === lower)
    if (byName) return byName
    const byPair = candidates.find((entry) => `${entry.provider.name}/${entry.model.name}`.toLowerCase() === lower)
    if (byPair) return byPair
    const partial = candidates.filter((entry) => entry.model.name.toLowerCase().includes(lower)
      || entry.model.id.toLowerCase().includes(lower))
    if (partial.length === 1) return partial[0]
    throw new Error(`没有找到模型「${ref}」。可用模型：${candidates.map((entry) => entry.model.name).join('、')}`)
  }

  return pickModel(state, sessionId, kind)
}

function textBlocks(text) {
  return [{ type: 'text', text }]
}

/** Resolve the workspace directory a generation should write into. */
async function defaultWorkspace(ctx, { agent, sessionId } = {}) {
  const workingDirectory = ctx.get?.('workingDirectory')
  let target = agent || null
  if (!target && sessionId) {
    try {
      target = ctx.get?.('agents')?.get?.(sessionId) || null
    } catch {
      target = null
    }
  }
  if (workingDirectory && target) {
    try {
      const resolved = await workingDirectory.ensure(target)
      if (typeof resolved === 'string' && resolved !== '') return resolved
    } catch {
      // fall through to the deployment default
    }
  }
  if (workingDirectory && typeof workingDirectory.defaultDirectory === 'string') {
    return workingDirectory.defaultDirectory
  }
  return process.cwd()
}

export function registerMediaTools(ctx, { store, generator }) {
  const disposers = []

  disposers.push(ctx.tools.register({
    name: 'media_list_models',
    description: '列出本机已接入的图片/视频模型（供应商、类型、支持的模式）。当用户问“有哪些模型”或你不确定该用哪个模型时先调用它。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          models: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                provider: { type: 'string' },
                mediaType: { type: 'string' },
                modes: { type: 'array', items: { type: 'string' } },
                selected: { type: 'boolean' },
              },
            },
          },
          activeModelId: { type: 'string' },
          imageModelId: { type: 'string' },
          videoModelId: { type: 'string' },
        },
      },
      render: (args, value) => {
        const models = value?.models || []
        if (models.length === 0) return textBlocks('还没有接入任何模型。请让用户在「设置 → API 接入」里添加供应商和模型。')
        const lines = models.map((model) => {
          const modes = model.modes.map((mode) => {
            if (mode === 'image') return '图片'
            if (mode === 'edit') return '编辑/参考生图'
            if (mode === 'video') return '视频'
            return '文生图'
          }).join('、')
          const media = model.mediaType === 'video' ? '视频' : '图片'
          const detail = modes === media || modes === '' ? media : `${media}，${modes}`
          return `- ${model.name}（${model.provider}，${detail}）${model.selected ? (model.mediaType === 'video' ? ' ← 视频已选' : ' ← 图片已选') : ''}`
        })
        return textBlocks(`已接入的模型：\n${lines.join('\n')}`)
      },
    },
    async execute(args, exec) {
      const sessionId = exec.agent?.id ? String(exec.agent.id) : null
      const models = modelList(store, sessionId)
        const imageModelId = models.find((model) => model.selected && model.mediaType !== 'video')?.id || ''
        const videoModelId = models.find((model) => model.selected && model.mediaType === 'video')?.id || ''
        return {
          models,
          imageModelId,
          videoModelId,
          activeModelId: imageModelId || videoModelId,
        }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'media_generate',
    description: '用已接入的图片/视频模型生成媒体。文生图给 prompt；编辑/参考生图额外给 images。视频模型同样接受 images：给 1 张时做参考图/首帧（reference 或 keyframe），给 2 张时可用首尾帧；不给 images 就是文生视频。默认使用用户在输入框里选中的图片/视频模型：不传 model 就用它，用户没有明确要求换模型时不要传 model。',
    timeoutMs: 30 * 60 * 1000,
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: '画面描述；编辑模式下写编辑指令，用 <imageN> 指代第 N 张参考图。',
        },
        mode: {
          type: 'string',
          enum: ['text2image', 'edit', 'text2video'],
          description: 'text2image=出图；edit=基于 images 改图/参考生图；text2video=出视频。省略时按是否给了 images 与所选模型推断。',
        },
        model: {
          type: 'string',
          description: '可选。省略就用用户在输入框里选中的模型（推荐）；只有用户明确要求换模型时才传。',
        },
        images: {
          type: 'array',
          items: { type: 'string' },
          description: '参考图，工作区相对路径或绝对路径（也可 http/data URL）。图片模型进入改图；视频模型进入参考图/首帧生成，两张时可用作首尾帧。',
        },
        audios: {
          type: 'array',
          items: { type: 'string' },
          description: '参考音频（仅 agnes-video-2.5 等支持多模态参考的视频模型），2–12 秒、最多 3 段；提示词里用 <Audio N> 指代。',
        },
        videos: {
          type: 'array',
          items: { type: 'string' },
          description: '参考视频（仅 agnes-video-2.5，参照其动作/节奏生成新视频），2–12 秒、最多 1 个；提示词里用 <Video 1> 指代，可用 params.startSeconds 指定读取起点。',
        },
        negative_prompt: {
          type: 'string',
          description: '负向提示词（模型/工作流支持时生效）。',
        },
        params: {
          type: 'object',
          description: '其它参数：seed / steps / cfg / width / height / aspect_ratio / megapixels / batch_size；视频另有 seconds、size、mode（text | keyframe | reference）、startSeconds（参考视频起点）、requireAudio。',
          additionalProperties: true,
        },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          jobId: { type: 'string' },
          status: { type: 'string' },
          model: { type: 'string' },
          selectionNote: { type: 'string' },
          mode: { type: 'string' },
          elapsedMs: { type: 'number' },
          outputs: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                file: { type: 'string' },
                mime: { type: 'string' },
                kind: { type: 'string' },
              },
            },
          },
        },
      },
      render: (args, value) => {
        const outputs = Array.isArray(value?.outputs) ? value.outputs : []
        const note = typeof value?.selectionNote === 'string' && value.selectionNote !== '' ? value.selectionNote : ''
        if (outputs.length === 0) return textBlocks([note, `生成结束但没有结果文件（任务 ${value?.jobId || '?'}）。`].filter(Boolean).join('\n'))
        const kind = outputs[0].kind === 'video' ? '视频' : '图片'
        const lines = outputs.map((output, index) => `${index + 1}. ${output.file}`)
        const seconds = value.elapsedMs ? Math.round(value.elapsedMs / 1000) : null
        return textBlocks([
          note,
          `已用「${value.model}」生成 ${outputs.length} 个${kind}${seconds === null ? '' : `，用时 ${seconds} 秒`}：`,
          ...lines,
          '',
          outputs[0].kind === 'video'
            ? '在回答里用 Markdown 链接给出视频文件路径。'
            : `在回答里用 Markdown 图片语法展示，例如：![生成结果](<${basename(outputs[0].file)}>)（路径见上）。`,
        ].filter((line, index) => !(line === '' && index === 0)).join('\n'))
      },
    },
    async execute(args, exec) {
      await store.load()
      const sessionId = exec.agent?.id ? String(exec.agent.id) : null
      const images = Array.isArray(args.images) ? args.images.filter((item) => typeof item === 'string' && item !== '') : []
      const audios = Array.isArray(args.audios) ? args.audios.filter((item) => typeof item === 'string' && item !== '') : []
      const videos = Array.isArray(args.videos) ? args.videos.filter((item) => typeof item === 'string' && item !== '') : []
      // Video-only inputs select the video pick; everything else uses the image
      // pick unless the caller names a model explicitly.
      const wantsVideo = args.mode === 'text2video' || (args.mode === undefined && (videos.length > 0 || audios.length > 0))
      const entry = resolveModel(store, { modelRef: args.model, sessionId, kind: wantsVideo ? 'video' : 'image' })
      // A video model accepts reference images as well: image-to-video and
      // keyframe control are the same call, the images pick the mode.
      let mode
      if (entry.model.mediaType === 'video' || wantsVideo) mode = 'video'
      else if (args.mode === 'edit' || (args.mode === undefined && images.length > 0)) mode = 'edit'
      else mode = 't2i'
      if (mode === 'edit' && images.length === 0) {
        throw new Error('编辑模式需要至少一张参考图（images）')
      }
      // When the call names a model, say whether it bypassed the user's pick:
      // the agent should follow the picker unless the user asked otherwise.
      const picked = effectivePick(store.state, sessionId, wantsVideo ? 'video' : 'image')
      const explicitRef = typeof args.model === 'string' ? args.model.trim() : ''
      const selectionNote = explicitRef !== '' && picked && picked.model.id !== entry.model.id
        ? `注意：用户在本会话选择的是「${picked.model.name}」（${picked.provider.name}），本次按你指定的「${entry.model.name}」执行。`
        : ''
      const { job, promise } = generator.start({
        modelId: entry.model.id,
        mode,
        prompt: args.prompt,
        negativePrompt: typeof args.negative_prompt === 'string' ? args.negative_prompt : '',
        images,
        audios,
        videos,
        params: args.params && typeof args.params === 'object' ? args.params : {},
        sessionId,
        agent: exec.agent || null,
      })
      await promise
      if (job.status !== 'success') {
        throw new Error(job.error?.message || (job.status === 'canceled' ? '生成已取消' : '生成失败'))
      }
      return {
        jobId: job.id,
        status: job.status,
        model: `${entry.provider.name}/${entry.model.name}`,
        selectionNote,
        mode,
        elapsedMs: job.durationMs || 0,
        outputs: job.outputs.map((output) => ({
          file: output.file,
          mime: output.mime,
          kind: output.kind || (job.mediaType === 'video' ? 'video' : 'image'),
        })),
      }
    },
  }))

  // Register the section only once the provider state is loaded: the new
  // incremental system prompt records an empty section for the session, and a
  // late first assembly (app start, right after an update) would otherwise
  // commit "no models" before the store finished reading.
  const promptDisposer = ctx.effect(() => {
    let sectionDisposer = null
    let cancelled = false
    void store.load().catch(() => undefined).then(() => {
      if (cancelled) return
      sectionDisposer = ctx.get?.('systemPrompt')?.section({
        name: 'dsh-api-plug',
        order: 62,
        // Shown to the model when the plugin unloads (reload, disable), so a
        // stale "the user picked X" instruction is explicitly withdrawn.
        retirement: '图片/视频生成插件已停用，不要再调用 media_generate 或 media_list_models；用户需要时重新启用插件即可。',
        // The assembly scope is the Agent, so the section names the models this
        // very session picked in the composer instead of a global default.
        text: (assemblyContext) => promptSectionText(store, sessionIdOf(assemblyContext)),
      })
    })
    return () => {
      cancelled = true
      if (typeof sectionDisposer === 'function') sectionDisposer()
    }
  })
  if (typeof promptDisposer === 'function') disposers.push(promptDisposer)

  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // disposing twice is harmless
      }
    }
  }
}

export { defaultWorkspace, modelList, promptSectionText, resolveModel, sessionIdOf }
