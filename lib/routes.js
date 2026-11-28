/**
 * Host HTTP surface used by the Settings page and the composer picker.
 *
 * Every route lives under one prefix (`/api-plug`) and is fenced the way a
 * loopback-only management surface must be: a request may come from this
 * page (same authority, or no Origin at all, as servers and `<img>` tags send)
 * but never from another site.
 */
import { readFile } from 'node:fs/promises'
import { ComfyClient, inferWorkflow, suggestModelName, trimBaseUrl } from './comfy.js'
import { selectionFor } from './store.js'

const MAX_BODY_BYTES = 8 * 1024 * 1024

function sendJson(res, status, payload) {
  const text = JSON.stringify(payload)
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  res.end(text)
}

function sendError(res, status, message, code) {
  sendJson(res, status, { error: { message, code: code || 'error' } })
}

function loopbackName(host) {
  if (typeof host !== 'string') return false
  const name = host.toLowerCase().split(':')[0]
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]'
}

/** Refuse a request that another site drove. */
function admitted(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const host = req.headers.host
  if (typeof host === 'string' && !loopbackName(host)) {
    const allowed = new Set((process.env.DSH_API_PLUG_HOSTS || '').split(',').map((item) => item.trim()).filter(Boolean))
    if (!allowed.has(host.toLowerCase())) return false
  }
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    const url = new URL(origin)
    if (url.host === host) return true
    if (url.port === '' && loopbackName(host)) return url.hostname === String(host).split(':')[0]
    return false
  } catch {
    return false
  }
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('请求体太大')
    chunks.push(chunk)
  }
  if (size === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}

function publicProvider(provider) {
  return {
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    enabled: provider.enabled,
    baseUrl: provider.baseUrl,
    hasApiKey: provider.apiKey !== '',
    headersJson: provider.headersJson,
    note: provider.note,
    // The whole model, workflows included: the Settings page edits these in
    // place, and an API key is the only field that never leaves the host.
    models: provider.models.map((model) => ({
      id: model.id,
      name: model.name,
      mediaType: model.mediaType,
      enabled: model.enabled,
      note: model.note,
      comfy: model.comfy,
      openai: model.openai,
      http: model.http,
    })),
  }
}

function publicState(store, { sessionId } = {}) {
  const state = store.state
  const models = []
  for (const provider of state.providers) {
    for (const model of provider.models) {
      models.push({
        id: model.id,
        name: model.name,
        mediaType: model.mediaType,
        enabled: model.enabled && provider.enabled,
        providerId: provider.id,
        providerName: provider.name,
        providerKind: provider.kind,
        modes: model.comfy
          ? [
            model.comfy.t2i?.workflow ? 't2i' : null,
            model.comfy.edit?.workflow ? 'edit' : null,
            model.comfy.video?.workflow ? 'video' : null,
          ].filter(Boolean)
          : (model.mediaType === 'video' ? ['video'] : ['t2i']),
        selected: false,
      })
    }
  }
  const sessionModelId = sessionId ? selectionFor(state, sessionId, 'image') : null
  const sessionVideoId = sessionId ? selectionFor(state, sessionId, 'video') : null
  const effective = (kind, explicit) => {
    const usable = (id) => {
      const model = models.find((item) => item.id === id)
      return model !== undefined && model.enabled && model.mediaType === kind
    }
    if (explicit && usable(explicit)) return explicit
    if (state.defaultModelId && usable(state.defaultModelId)) return state.defaultModelId
    const fallback = models.find((model) => model.enabled && model.mediaType === kind)
    return fallback ? fallback.id : null
  }
  const imageModelId = effective('image', sessionModelId)
  const videoModelId = effective('video', sessionVideoId)
  for (const model of models) model.selected = model.id === imageModelId || model.id === videoModelId
  return {
    providers: state.providers.map(publicProvider),
    models,
    defaultModelId: state.defaultModelId,
    imageModelId,
    videoModelId,
    sessionImageModelId: sessionModelId,
    sessionVideoModelId: sessionVideoId,
    activeModelId: imageModelId || videoModelId || null,
  }
}

function normalizeProviderInput(body, existing) {
  const kind = body.kind === 'comfyui' || body.kind === 'openai' ? body.kind : 'http'
  const provider = {
    id: existing?.id || (typeof body.id === 'string' && body.id !== '' ? body.id : undefined),
    name: String(body.name || '').trim() || existing?.name || '未命名供应商',
    kind,
    enabled: typeof body.enabled === 'boolean' ? body.enabled : (existing?.enabled ?? true),
    baseUrl: String(body.baseUrl ?? existing?.baseUrl ?? '').trim(),
    headersJson: String(body.headersJson ?? existing?.headersJson ?? ''),
    note: String(body.note ?? existing?.note ?? ''),
    apiKey: existing?.apiKey || '',
    models: existing?.models || [],
  }
  if (typeof body.apiKey === 'string') provider.apiKey = body.apiKey
  return provider
}

function normalizeComfyBranch(raw) {
  if (!raw || typeof raw !== 'object' || !raw.workflow || typeof raw.workflow !== 'object') return null
  if (!nodeHasClassType(raw.workflow)) {
    throw new Error('工作流必须是「API 格式」：请用 ComfyUI 的「工作流 → 导出（API）」再导出一次')
  }
  const inferred = inferWorkflow(raw.workflow)
  return {
    workflow: raw.workflow,
    paramMap: raw.paramMap && Array.isArray(raw.paramMap.params) ? raw.paramMap : inferred,
    defaults: raw.defaults && typeof raw.defaults === 'object' ? raw.defaults : null,
    sourceName: typeof raw.sourceName === 'string' ? raw.sourceName : '',
    meta: {
      ok: inferred.ok !== false,
      params: (inferred.params || []).map((param) => param.name),
      missingClasses: inferred.missingClasses || [],
      outputs: inferred.outputs || [],
      warnings: inferred.warnings || [],
      inferredAt: Date.now(),
    },
  }
}

function normalizeComfy(comfy) {
  if (!comfy || typeof comfy !== 'object') return null
  const t2i = normalizeComfyBranch(comfy.t2i)
  const edit = normalizeComfyBranch(comfy.edit)
  const video = normalizeComfyBranch(comfy.video)
  if (!t2i && !edit && !video) return null
  return { t2i, edit, video, timeoutMs: Number.isFinite(comfy.timeoutMs) ? comfy.timeoutMs : 900000 }
}

function normalizeModelInput(body, existing) {
  const incoming = body && typeof body === 'object' ? body : {}
  const model = {
    id: existing?.id || (typeof incoming.id === 'string' && incoming.id !== '' ? incoming.id : undefined),
    name: String(incoming.name || '').trim() || existing?.name || '未命名模型',
    mediaType: incoming.mediaType === 'image'
      ? 'image'
      : (incoming.mediaType === 'video' ? 'video' : (existing?.mediaType || 'image')),
    enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : (existing?.enabled ?? true),
    note: String(incoming.note ?? existing?.note ?? ''),
    comfy: normalizeComfy(incoming.comfy),
    openai: incoming.openai && typeof incoming.openai === 'object' ? incoming.openai : null,
    http: incoming.http && typeof incoming.http === 'object' ? incoming.http : null,
  }
  return model
}

function nodeHasClassType(workflow) {
  return Object.values(workflow || {}).some((node) => node && typeof node === 'object' && typeof node.class_type === 'string')
}

/** Candidate model-list URLs for one supplier base URL, most specific first. */
function modelListUrls(baseUrl) {
  const base = trimBaseUrl(baseUrl)
  const urls = []
  if (/\/v\d+$/i.test(base)) urls.push(`${base}/models`)
  urls.push(`${base}/v1/models`, `${base}/models`)
  return [...new Set(urls)]
}

/** Accept the OpenAI `{data:[{id}]}`, a bare array and `{models:[...]}` shapes. */
function extractModelIds(payload) {
  if (payload === null || payload === undefined) return []
  const rows = Array.isArray(payload)
    ? payload
    : (Array.isArray(payload.data) ? payload.data : (Array.isArray(payload.models) ? payload.models : []))
  const ids = []
  for (const row of rows) {
    if (typeof row === 'string' && row !== '') {
      ids.push(row)
      continue
    }
    if (row && typeof row === 'object') {
      const id = row.id || row.model || row.name
      if (typeof id === 'string' && id !== '') ids.push(id)
    }
  }
  return [...new Set(ids)].map((id) => ({ id }))
}

function parseHeaderJson(text) {
  if (typeof text !== 'string' || text.trim() === '') return {}
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const headers = {}
    for (const [key, value] of Object.entries(parsed)) headers[key] = String(value)
    return headers
  } catch {
    return {}
  }
}

/**
 * Build the route handler.
 * @param {{store, generator, logger, resolveWorkspace}} deps
 */
export function createRoutes({ store, generator, logger, resolveWorkspace }) {
  return async function handle(req, res) {
    if (!admitted(req)) {
      sendError(res, 403, '这个请求来自不受信任的地址，已拒绝', 'forbidden_origin')
      return
    }
    const url = new URL(req.url || '/', 'http://localhost')
    const path = url.pathname.replace(/\/+$/, '') || '/api-plug'
    const method = (req.method || 'GET').toUpperCase()

    try {
      if (method === 'GET' && path === '/api-plug/state') {
        await store.load()
        sendJson(res, 200, {
          ...publicState(store, { sessionId: url.searchParams.get('sessionId') || undefined }),
          dataDir: store.dir,
        })
        return
      }

      if (method === 'POST' && path === '/api-plug/provider/save') {
        const body = await readJson(req)
        const id = typeof body.id === 'string' && body.id !== ''
          ? body.id
          : `p_${Math.random().toString(16).slice(2, 10)}`
        await store.update((draft) => {
          const index = body.id ? draft.providers.findIndex((item) => item.id === body.id) : -1
          const existing = index >= 0 ? draft.providers[index] : null
          const provider = normalizeProviderInput(body, existing)
          provider.id = id
          if (Array.isArray(body.models)) {
            provider.models = body.models.map((model) => normalizeModelInput(
              model,
              provider.models.find((item) => item.id === model?.id) || null,
            ))
          }
          if (index >= 0) draft.providers[index] = provider
          else draft.providers.push(provider)
          // A model saved or removed through this route can be the default or a
          // session's pick; keep those references honest here instead of only in
          // the per-model delete route.
          const known = new Set(draft.providers.flatMap((entry) => entry.models.map((model) => model.id)))
          if (draft.defaultModelId !== null && !known.has(draft.defaultModelId)) draft.defaultModelId = null
          for (const [sessionId, entry] of Object.entries(draft.selections)) {
            for (const kind of ['image', 'video']) {
              if (entry[kind] && !known.has(entry[kind])) delete entry[kind]
            }
            if (Object.keys(entry).length === 0) delete draft.selections[sessionId]
          }
        })
        await store.load()
        const provider = store.state.providers.find((item) => item.id === id) || null
        sendJson(res, 200, { ok: true, provider: provider ? publicProvider(provider) : null, state: publicState(store) })
        return
      }

      if (method === 'POST' && path === '/api-plug/provider/delete') {
        const body = await readJson(req)
        await store.update((draft) => {
          draft.providers = draft.providers.filter((item) => item.id !== body.id)
          for (const [sessionId, entry] of Object.entries(draft.selections)) {
            for (const kind of ['image', 'video']) {
              const stillThere = entry[kind] && draft.providers.some((provider) => provider.models.some((model) => model.id === entry[kind]))
              if (!stillThere) delete entry[kind]
            }
            if (Object.keys(entry).length === 0) delete draft.selections[sessionId]
          }
          if (!draft.providers.some((provider) => provider.models.some((model) => model.id === draft.defaultModelId))) {
            draft.defaultModelId = null
          }
        })
        await store.load()
        sendJson(res, 200, { ok: true, state: publicState(store) })
        return
      }

      if (method === 'POST' && path === '/api-plug/model/save') {
        const body = await readJson(req)
        const state = await store.load()
        const providerIndex = state.providers.findIndex((item) => item.id === body.providerId)
        if (providerIndex < 0) {
          sendError(res, 404, '没有找到这个供应商', 'provider_not_found')
          return
        }
        await store.update((draft) => {
          const provider = draft.providers[providerIndex]
          const modelIndex = body.modelId ? provider.models.findIndex((item) => item.id === body.modelId) : -1
          const existing = modelIndex >= 0 ? provider.models[modelIndex] : null
          const model = normalizeModelInput(body, existing)
          if (model.id === undefined) model.id = `m_${Math.random().toString(16).slice(2, 10)}`
          if (modelIndex >= 0) provider.models[modelIndex] = model
          else provider.models.push(model)
        })
        await store.load()
        sendJson(res, 200, { ok: true, state: publicState(store) })
        return
      }

      if (method === 'POST' && path === '/api-plug/model/delete') {
        const body = await readJson(req)
        await store.update((draft) => {
          const provider = draft.providers.find((item) => item.id === body.providerId)
          if (!provider) return
          provider.models = provider.models.filter((model) => model.id !== body.modelId)
          if (draft.defaultModelId === body.modelId) draft.defaultModelId = null
          for (const [sessionId, entry] of Object.entries(draft.selections)) {
            for (const kind of ['image', 'video']) {
              if (entry[kind] === body.modelId) delete entry[kind]
            }
            if (Object.keys(entry).length === 0) delete draft.selections[sessionId]
          }
        })
        await store.load()
        sendJson(res, 200, { ok: true, state: publicState(store) })
        return
      }

      if (method === 'POST' && path === '/api-plug/default') {
        const body = await readJson(req)
        await store.update((draft) => {
          const exists = draft.providers.some((provider) => provider.models.some((model) => model.id === body.modelId))
          draft.defaultModelId = exists ? body.modelId : null
        })
        await store.load()
        sendJson(res, 200, { ok: true, state: publicState(store) })
        return
      }

      if (method === 'POST' && path === '/api-plug/selection') {
        const body = await readJson(req)
        if (typeof body.sessionId !== 'string' || body.sessionId === '') {
          sendError(res, 400, '缺少 sessionId', 'bad_request')
          return
        }
        await store.update((draft) => {
          const current = draft.selections[body.sessionId]
          const entry = current && typeof current === 'object' ? { ...current } : {}
          const modelById = (id) => {
            for (const provider of draft.providers) {
              const found = provider.models.find((model) => model.id === id)
              if (found) return found
            }
            return null
          }
          const assign = (kind, id) => {
            if (typeof id !== 'string') return false
            if (id === '') {
              delete entry[kind]
              return true
            }
            entry[kind] = id
            return true
          }
          let touched = assign('image', body.imageModelId)
          touched = assign('video', body.videoModelId) || touched
          // Legacy single-model callers: file the id under its own media type.
          if (!touched && typeof body.modelId === 'string') {
            if (body.modelId === '') delete draft.selections[body.sessionId]
            else {
              const model = modelById(body.modelId)
              assign(model && model.mediaType === 'video' ? 'video' : 'image', body.modelId)
            }
          }
          if (Object.keys(entry).length === 0) delete draft.selections[body.sessionId]
          else draft.selections[body.sessionId] = entry
        })
        await store.load()
        sendJson(res, 200, { ok: true, state: publicState(store, { sessionId: body.sessionId }) })
        return
      }

      if (method === 'POST' && path === '/api-plug/comfy/probe') {
        const body = await readJson(req)
        const client = new ComfyClient({ baseUrl: body.baseUrl })
        const stats = await client.systemStats()
        const queue = await client.queue().catch(() => null)
        let workflowCount = 0
        let version = ''
        try {
          const info = await client.objectInfo()
          workflowCount = info && typeof info === 'object' ? Object.keys(info).length : 0
        } catch {
          workflowCount = 0
        }
        version = String(stats?.system?.comfyui_version || '')
        sendJson(res, 200, {
          ok: true,
          baseUrl: trimBaseUrl(body.baseUrl),
          version,
          nodeClasses: workflowCount,
          devices: Array.isArray(stats?.devices)
            ? stats.devices.map((device) => ({
              name: device.name,
              vramTotal: device.vram_total,
              vramFree: device.vram_free,
            }))
            : [],
          queue: queue
            ? { running: (queue.queue_running || []).length, pending: (queue.queue_pending || []).length }
            : null,
        })
        return
      }

      if (method === 'POST' && path === '/api-plug/comfy/inspect') {
        const body = await readJson(req)
        const workflow = body.workflow && typeof body.workflow === 'object'
          ? body.workflow
          : JSON.parse(String(body.workflowText || '{}'))
        let objectInfo = null
        let connection = null
        if (typeof body.baseUrl === 'string' && body.baseUrl.trim() !== '') {
          try {
            objectInfo = await new ComfyClient({ baseUrl: body.baseUrl }).objectInfo()
            connection = 'connected'
          } catch (error) {
            connection = `unreachable: ${error.message}`
          }
        }
        const inferred = inferWorkflow(workflow, { objectInfo })
        sendJson(res, 200, { ok: inferred.ok, inferred, connection })
        return
      }

      if (method === 'POST' && path === '/api-plug/comfy/analyze') {
        const body = await readJson(req)
        let workflow
        try {
          workflow = JSON.parse(String(body.workflowText || '{}'))
        } catch (error) {
          sendError(res, 400, `工作流 JSON 解析失败：${error.message}`, 'bad_json')
          return
        }
        if (workflow && Array.isArray(workflow.nodes) && !nodeHasClassType(workflow)) {
          sendError(res, 400, '这是「导出（UI）」的格式：请在 ComfyUI 里用「工作流 → 导出（API）」再导出一次', 'ui_format')
          return
        }
        let objectInfo = null
        let connection = null
        if (typeof body.baseUrl === 'string' && body.baseUrl.trim() !== '') {
          try {
            objectInfo = await new ComfyClient({ baseUrl: body.baseUrl }).objectInfo()
            connection = 'connected'
          } catch (error) {
            connection = `unreachable: ${error.message}`
          }
        }
        const inferred = inferWorkflow(workflow, { objectInfo })
        const name = suggestModelName(workflow, typeof body.fileName === 'string' ? body.fileName : '')
        const mediaType = (inferred.outputs || []).some((output) => output.kind === 'video') ? 'video' : 'image'
        sendJson(res, 200, {
          ok: inferred.ok !== false,
          error: inferred.error || null,
          name,
          mediaType,
          suggestedMode: (inferred.imageParams || []).length > 0 ? 'edit' : 't2i',
          inferred: {
            params: (inferred.params || []).map((param) => param.name),
            outputs: inferred.outputs || [],
            missingClasses: inferred.missingClasses || [],
            warnings: inferred.warnings || [],
          },
          connection,
        })
        return
      }

      if (method === 'POST' && path === '/api-plug/supplier/models') {
        const body = await readJson(req)
        await store.load()
        const provider = typeof body.providerId === 'string' && body.providerId !== ''
          ? store.state.providers.find((item) => item.id === body.providerId) || null
          : null
        const baseUrl = String(body.baseUrl || (provider && provider.baseUrl) || '').trim()
        if (baseUrl === '') {
          sendError(res, 400, '先填供应商的基础地址', 'bad_request')
          return
        }
        const apiKey = typeof body.apiKey === 'string' && body.apiKey !== ''
          ? body.apiKey
          : (provider && provider.apiKey) || ''
        const headers = parseHeaderJson(body.headersJson !== undefined
          ? body.headersJson
          : (provider && provider.headersJson) || '')
        if (apiKey !== '') headers.authorization = headers.authorization || `Bearer ${apiKey}`
        const attempts = []
        for (const url of modelListUrls(baseUrl)) {
          try {
            const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) })
            if (!response.ok) {
              attempts.push(`${url} → HTTP ${response.status}`)
              continue
            }
            const payload = await response.json().catch(() => null)
            const models = extractModelIds(payload)
            if (models.length > 0) {
              sendJson(res, 200, { ok: true, source: url, models })
              return
            }
            attempts.push(`${url} → 响应里没有模型`)
          } catch (error) {
            attempts.push(`${url} → ${error && error.message ? error.message : error}`)
          }
        }
        sendJson(res, 200, { ok: false, models: [], error: `没能从上游取到模型列表：${attempts.join('；')}` })
        return
      }

      if (method === 'POST' && path === '/api-plug/generate') {
        const body = await readJson(req)
        if (typeof body.prompt !== 'string' || body.prompt.trim() === '') {
          sendError(res, 400, '缺少 prompt', 'bad_request')
          return
        }
        await store.load()
        const images = Array.isArray(body.images) ? body.images : []
        const audios = Array.isArray(body.audios) ? body.audios : []
        const videos = Array.isArray(body.videos) ? body.videos : []
        // The composer keeps one pick per media type; an explicit modelId wins,
        // otherwise the video picks video media and the image pick covers the rest.
        const wantsVideo = body.mode === 'video' || (body.mode === undefined && (videos.length > 0 || audios.length > 0))
        const pickId = (kind) => {
          const explicit = selectionFor(store.state, body.sessionId, kind)
          if (explicit) return explicit
          const models = store.state.providers.flatMap((provider) => provider.models)
          const fallback = models.find((model) => model.id === store.state.defaultModelId && model.mediaType === kind)
          if (fallback) return fallback.id
          return (models.find((model) => model.mediaType === kind && model.enabled) || {}).id || null
        }
        const modelId = typeof body.modelId === 'string' && body.modelId !== ''
          ? body.modelId
          : pickId(wantsVideo ? 'video' : 'image')
        if (!modelId) {
          sendError(res, 400, '还没有选择模型，请先在设置里添加并选择', 'no_model')
          return
        }
        const modelEntry = store.state.providers
          .flatMap((provider) => provider.models.map((entry) => ({ provider, model: entry })))
          .find((entry) => entry.model.id === modelId) || null
        // A video model treats every request as video, including image-to-video:
        // the images select reference/keyframe on the video endpoint.
        const isVideoModel = modelEntry !== null && modelEntry.model.mediaType === 'video'
        const mode = isVideoModel || body.mode === 'video'
          ? 'video'
          : (body.mode === 'edit' || (body.mode === undefined && images.length > 0) ? 'edit' : 't2i')
        const { job } = generator.start({
          modelId,
          mode,
          prompt: body.prompt,
          negativePrompt: typeof body.negativePrompt === 'string' ? body.negativePrompt : '',
          images,
          audios,
          videos,
          params: body.params && typeof body.params === 'object' ? body.params : {},
          sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
        })
        sendJson(res, 202, { job })
        return
      }

      if (method === 'POST' && path === '/api-plug/job/cancel') {
        const body = await readJson(req)
        const job = await generator.cancel(body.id)
        sendJson(res, 200, { job })
        return
      }

      if (method === 'GET' && path === '/api-plug/job') {
        const id = url.searchParams.get('id') || ''
        const job = generator.getJob(id)
        if (!job) {
          sendError(res, 404, '没有这个任务', 'job_not_found')
          return
        }
        sendJson(res, 200, { job })
        return
      }

      if (method === 'GET' && path === '/api-plug/jobs') {
        sendJson(res, 200, { jobs: generator.listJobs().slice(0, 20) })
        return
      }

      if (method === 'GET' && path === '/api-plug/file') {
        const jobId = url.searchParams.get('jobId') || ''
        const index = Number(url.searchParams.get('index') || '0')
        const job = generator.getJob(jobId)
        const output = job?.outputs.find((item) => item.index === index)
        if (!output) {
          sendError(res, 404, '没有这个结果文件', 'file_not_found')
          return
        }
        const buffer = await readFile(output.file)
        res.writeHead(200, {
          'cache-control': 'no-store',
          'content-type': output.mime || 'application/octet-stream',
          'content-length': buffer.length,
        })
        res.end(buffer)
        return
      }

      sendError(res, 404, `没有这个接口：${method} ${path}`, 'not_found')
    } catch (error) {
      const message = error && error.message ? error.message : String(error)
      logger?.warn?.(`[dsh-api-plug] ${method} ${path} failed: ${message}`)
      if (/ComfyUI 返回|无法访问 ComfyUI|供应商返回|请求失败|超时|网络/.test(message)) {
        sendError(res, 502, message, 'upstream')
        return
      }
      sendError(res, 400, message, 'bad_request')
    }
  }
}

export { publicState, sendJson, sendError }
