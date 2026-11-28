/**
 * Generation jobs.
 *
 * One job is one media request against one model. The three provider kinds
 * share the job lifecycle; only `runJob` differs:
 *
 * - `comfyui`  — upload reference images, submit the API workflow, poll
 *                `/history`, download `/view` results (image or video nodes).
 * - `openai`   — `/v1/images/generations` and `/v1/images/edits`.
 * - `http`     — a user-authored request template with a JSON result path,
 *                optionally polling a task URL (submit-and-wait suppliers).
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import {
  ComfyClient,
  applyWorkflow,
  collectOutputs,
  collectTextOutputs,
  describeHistoryError,
  inferWorkflow,
  trimBaseUrl,
} from './comfy.js'

const POLL_INTERVAL_MS = 1500
const MAX_JOBS = 60

function nowId() {
  const stamp = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  const date = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}`
  const time = `${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`
  return `job_${date}_${time}_${randomUUID().slice(0, 6)}`
}

function errorMessage(error) {
  return error && typeof error.message === 'string' ? error.message : String(error)
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('任务已取消'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(new Error('任务已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Decode `data:` URLs; everything else is treated as a local file path. */
async function readImageInput(source, { workspaceDir }) {
  const text = typeof source === 'string' ? source.trim() : ''
  if (text === '') throw new Error('参考图为空')
  const dataUrl = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(text)
  if (dataUrl) {
    const buffer = dataUrl[2]
      ? Buffer.from(dataUrl[3], 'base64')
      : Buffer.from(decodeURIComponent(dataUrl[3]), 'binary')
    const ext = (dataUrl[1] || 'image/png').split('/')[1] || 'png'
    return { buffer, filename: `ref.${ext}`, mime: dataUrl[1] || 'image/png' }
  }
  const path = isAbsolute(text) ? text : join(workspaceDir, text)
  const buffer = await readFile(path)
  return { buffer, filename: basename(path), mime: mimeOf(path) }
}

function mimeOf(path) {
  const ext = extname(path).toLowerCase()
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.mp4') return 'video/mp4'
  if (ext === '.webm') return 'video/webm'
  if (ext === '.mov') return 'video/quicktime'
  if (ext === '.mp3') return 'audio/mpeg'
  if (ext === '.wav') return 'audio/wav'
  if (ext === '.m4a') return 'audio/mp4'
  if (ext === '.aac') return 'audio/aac'
  if (ext === '.ogg') return 'audio/ogg'
  if (ext === '.flac') return 'audio/flac'
  return 'image/png'
}

function extensionFor(mime, fallback) {
  const map = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/quicktime': '.mov',
  }
  return map[(mime || '').split(';')[0]] || fallback || '.bin'
}

function walkPath(root, path) {
  if (typeof path !== 'string' || path.trim() === '') return undefined
  let cursor = root
  for (const raw of path.split('.')) {
    if (cursor === null || cursor === undefined) return undefined
    const key = raw.trim()
    if (key === '') continue
    if (Array.isArray(cursor)) {
      const index = Number(key)
      if (!Number.isInteger(index)) return undefined
      cursor = cursor[index]
      continue
    }
    if (typeof cursor !== 'object') return undefined
    cursor = cursor[key]
  }
  return cursor
}

function substitute(template, vars) {
  return String(template || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key) => {
    const value = vars[key]
    return value === undefined || value === null ? '' : String(value)
  })
}

function escapeJson(text) {
  return JSON.stringify(String(text)).slice(1, -1)
}

/**
 * Resolve the API root from a supplier base URL that may already be an
 * endpoint. Users paste `https://…/api/v3/images/generations` as often as
 * `https://…/api/v3`, and composing `/v1` onto the former produced URLs that
 * the provider answered with an unparseable-body error.
 */
function apiRoot(baseUrl) {
  let base = trimBaseUrl(baseUrl)
  base = base.replace(/\/images\/(generations|edits)$/i, '')
  base = base.replace(/\/videos?$/i, '')
  base = base.replace(/\/+$/, '')
  if (/\/v\d+$/.test(base)) return base
  return `${base}/v1`
}

/** Parse a `headersJson` field into an object, reporting a usable error. */
function parseHeaders(text) {
  if (typeof text !== 'string' || text.trim() === '') return {}
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('必须是对象')
    const headers = {}
    for (const [key, value] of Object.entries(parsed)) headers[key] = String(value)
    return headers
  } catch (error) {
    throw new Error(`自定义请求头不是合法 JSON：${errorMessage(error)}`)
  }
}

async function fetchWithTimeout(url, { method = 'GET', headers, body, timeoutMs = 120000, signal } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    return await fetch(url, { method, headers, body, signal: controller.signal })
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`请求超时或被取消：${url}`)
    throw new Error(`请求失败：${url}（${errorMessage(error)}）`)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

async function readResponseMedia(response, { signal }) {
  const contentType = (response.headers.get('content-type') || '').split(';')[0]
  if (contentType.startsWith('image/') || contentType.startsWith('video/')) {
    return { buffer: Buffer.from(await response.arrayBuffer()), mime: contentType }
  }
  const text = await response.text()
  const parsed = (() => {
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  })()
  if (parsed === null) {
    if (/^https?:\/\//i.test(text.trim())) {
      return await downloadMedia(text.trim(), { signal })
    }
    throw new Error('响应既不是媒体也不是 JSON')
  }
  return { json: parsed }
}

async function downloadMedia(url, { signal }) {
  const response = await fetchWithTimeout(url, { signal })
  if (!response.ok) throw new Error(`下载生成结果失败（HTTP ${response.status}）`)
  const contentType = (response.headers.get('content-type') || '').split(';')[0] || 'application/octet-stream'
  return { buffer: Buffer.from(await response.arrayBuffer()), mime: contentType }
}

/** Download a video task's content endpoint (OpenAI-style suppliers). */
async function downloadVideoContent(url, headers, controller) {
  const response = await fetchWithTimeout(url, { headers, timeoutMs: 300000, signal: controller.signal })
  if (!response.ok) throw new Error(`视频已生成但下载失败（HTTP ${response.status}）`)
  const mime = (response.headers.get('content-type') || 'video/mp4').split(';')[0]
  return { buffer: Buffer.from(await response.arrayBuffer()), mime }
}

/**
 * Find the media URL a finished video task reports, skipping image URLs.
 * Suppliers disagree on the field name (`video_url`, `url`, nested `data`),
 * so the search prefers those keys and then walks the whole JSON.
 */
function findMediaUrl(value, depth = 0) {
  if (depth > 6 || value === null || value === undefined) return null
  if (typeof value === 'string') {
    if (!/^https?:\/\//i.test(value)) return null
    if (/\.(png|jpe?g|webp|gif|bmp|svg)(\?|$)/i.test(value)) return null
    return value
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findMediaUrl(item, depth + 1)
      if (found) return found
    }
    return null
  }
  if (typeof value !== 'object') return null
  const preferred = ['video_url', 'videoUrl', 'output_url', 'result_url', 'download_url', 'url', 'file', 'src']
  for (const key of preferred) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      const found = findMediaUrl(value[key], depth + 1)
      if (found) return found
    }
  }
  for (const item of Object.values(value)) {
    const found = findMediaUrl(item, depth + 1)
    if (found) return found
  }
  return null
}

function mediaFromValue(value, { signal }) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error('结果路径没有取到地址')
  }
  const text = value.trim()
  const dataUrl = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(text)
  if (dataUrl) {
    return Promise.resolve({
      buffer: Buffer.from(dataUrl[3], 'base64'),
      mime: dataUrl[1] || 'image/png',
    })
  }
  if (/^https?:\/\//i.test(text)) return downloadMedia(text, { signal })
  // A bare base64 payload is accepted when it is long enough to be media.
  if (text.length > 512 && /^[A-Za-z0-9+/=\r\n]+$/.test(text)) {
    return Promise.resolve({ buffer: Buffer.from(text, 'base64'), mime: 'image/png' })
  }
  throw new Error('结果路径取到的既不是 URL 也不是 base64 媒体')
}

/** Owns the job list and the provider-specific runners. */
export class Generator {
  constructor({ store, logger, resolveWorkspace } = {}) {
    this.store = store
    this.logger = logger
    this.resolveWorkspace = resolveWorkspace || (() => process.cwd())
    this.jobs = new Map()
    this.controllers = new Map()
  }

  findModel(modelId) {
    return this.store.state?.providers
      ?.flatMap((provider) => provider.models.map((model) => ({ provider, model })))
      .find((entry) => entry.model.id === modelId) || null
  }

  createJob(input) {
    const job = {
      id: nowId(),
      status: 'queued',
      mode: input.mode === 'edit' ? 'edit' : (input.mode === 'video' ? 'video' : 't2i'),
      prompt: typeof input.prompt === 'string' ? input.prompt : '',
      negativePrompt: typeof input.negativePrompt === 'string' ? input.negativePrompt : '',
      images: Array.isArray(input.images) ? input.images.filter((item) => typeof item === 'string' && item !== '') : [],
      audios: Array.isArray(input.audios) ? input.audios.filter((item) => typeof item === 'string' && item !== '') : [],
      videos: Array.isArray(input.videos) ? input.videos.filter((item) => typeof item === 'string' && item !== '') : [],
      params: input.params && typeof input.params === 'object' ? input.params : {},
      mediaType: input.mediaType,
      sessionId: input.sessionId || null,
      providerId: input.providerId,
      providerName: input.providerName,
      modelId: input.modelId,
      modelName: input.modelName,
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      progress: { value: 0, max: 0, label: '排队中' },
      outputs: [],
      error: null,
      dir: null,
      resolved: null,
    }
    this.jobs.set(job.id, job)
    this.prune()
    return job
  }

  prune() {
    if (this.jobs.size <= MAX_JOBS) return
    const finished = [...this.jobs.values()]
      .filter((job) => job.status === 'success' || job.status === 'error' || job.status === 'canceled')
      .sort((a, b) => a.createdAt - b.createdAt)
    while (this.jobs.size > MAX_JOBS && finished.length > 0) {
      const job = finished.shift()
      this.jobs.delete(job.id)
    }
  }

  getJob(id) {
    return this.jobs.get(id) || null
  }

  listJobs() {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt)
  }

  /**
   * Start a job and return immediately. The returned promise resolves when
   * the job settles, so a caller that wants to wait can await it; the HTTP
   * route ignores it and lets the browser poll.
   */
  start(input) {
    const entry = this.findModel(input.modelId)
    if (!entry) throw new Error('没有找到这个模型，请先在设置里添加')
    const { provider, model } = entry
    if (!model.enabled) throw new Error(`模型「${model.name}」已停用`)
    if (!provider.enabled) throw new Error(`供应商「${provider.name}」已停用`)

    const job = this.createJob({
      ...input,
      providerId: provider.id,
      providerName: provider.name,
      modelId: model.id,
      modelName: model.name,
      mediaType: model.mediaType,
    })

    const controller = new AbortController()
    this.controllers.set(job.id, controller)
    job.agent = input.agent || null
    const promise = (async () => {
      job.status = 'running'
      job.startedAt = Date.now()
      try {
        const workspaceDir = await this.resolveWorkspace({ sessionId: job.sessionId, agent: job.agent })
        job.dir = join(workspaceDir, 'api-plug-output', job.id)
        await mkdir(job.dir, { recursive: true })
        if (provider.kind === 'comfyui') await this.runComfy({ job, provider, model, controller, workspaceDir })
        else if (provider.kind === 'openai') await this.runOpenAI({ job, provider, model, controller, workspaceDir })
        else await this.runHttp({ job, provider, model, controller, workspaceDir })
        job.status = 'success'
        job.progress = { value: 1, max: 1, label: '完成' }
      } catch (error) {
        const canceled = controller.signal.aborted || job.status === 'canceled'
        job.status = canceled ? 'canceled' : 'error'
        job.error = canceled ? null : { message: errorMessage(error) }
        job.progress = { value: 0, max: 0, label: canceled ? '已取消' : '失败' }
      } finally {
        job.finishedAt = Date.now()
        job.durationMs = job.startedAt ? job.finishedAt - job.startedAt : null
        this.controllers.delete(job.id)
        delete job.agent
        await this.persist(job)
      }
      return job
    })()

    return { job, promise }
  }

  async persist(job) {
    if (!job.dir) return
    try {
      const snapshot = {
        id: job.id,
        status: job.status,
        model: { id: job.modelId, name: job.modelName, mediaType: job.mediaType },
        provider: { id: job.providerId, name: job.providerName },
        prompt: job.prompt,
        mode: job.mode,
        resolved: job.resolved,
        outputs: job.outputs,
        error: job.error,
        createdAt: job.createdAt,
        durationMs: job.durationMs,
      }
      await writeFile(join(job.dir, 'job.json'), JSON.stringify(snapshot, null, 2), 'utf8')
    } catch (error) {
      this.logger?.warn?.(`[dsh-api-plug] cannot write job snapshot: ${errorMessage(error)}`)
    }
  }

  async cancel(id) {
    const job = this.jobs.get(id)
    if (!job) throw new Error('没有这个任务')
    if (job.status === 'success' || job.status === 'error') return job
    job.status = 'canceled'
    job.progress = { value: 0, max: 0, label: '已取消' }
    this.controllers.get(id)?.abort()
    if (job.comfyPromptId) {
      const entry = this.findModel(job.modelId)
      if (entry) {
        const client = new ComfyClient({ baseUrl: entry.provider.baseUrl })
        await client.deleteFromQueue(job.comfyPromptId)
        await client.interrupt()
      }
    }
    return job
  }

  async saveMedia(job, { buffer, mime, index }) {
    const ext = extensionFor(mime, '.bin')
    const filename = `${String(index).padStart(3, '0')}_${job.id}${ext}`
    const file = join(job.dir, filename)
    await writeFile(file, buffer)
    return {
      index,
      file,
      url: `/api-plug/file?jobId=${encodeURIComponent(job.id)}&index=${index}`,
      mime,
      bytes: buffer.length,
    }
  }

  /* -------------------------------------------------------------- */
  /* ComfyUI                                                         */
  /* -------------------------------------------------------------- */

  async runComfy({ job, provider, model, controller, workspaceDir }) {
    const settings = model.comfy || {}
    const hasImages = Array.isArray(job.images) && job.images.length > 0
    let resolvedMode = job.mode === 'video' ? 'video' : (job.mode === 'edit' ? 'edit' : 't2i')
    let branch = resolvedMode === 'video'
      ? settings.video
      : (resolvedMode === 'edit' ? settings.edit : settings.t2i)
    // A video-only model still answers a plain generation request with its
    // video workflow; an image workflow remains the fallback for edit mode.
    if (!branch && resolvedMode !== 'edit' && settings.video) {
      branch = settings.video
      resolvedMode = 'video'
    }
    if (!branch && resolvedMode === 'edit') {
      branch = settings.t2i
      resolvedMode = 't2i'
    }
    if (!branch && resolvedMode === 't2i' && settings.edit) {
      branch = settings.edit
      resolvedMode = 'edit'
    }
    if (!branch || !branch.workflow) {
      throw new Error(
        resolvedMode === 'edit'
          ? '这个模型没有配置「编辑/参考生图」工作流'
          : resolvedMode === 'video'
            ? '这个模型没有配置「视频」工作流'
            : '这个模型没有配置「文生图」工作流',
      )
    }
    if (resolvedMode === 'edit' && !hasImages) {
      throw new Error('编辑/参考生图需要至少一张参考图')
    }

    const client = new ComfyClient({ baseUrl: provider.baseUrl, timeoutMs: 30000 })
    const spec = branch.paramMap && Array.isArray(branch.paramMap.params)
      ? branch.paramMap
      : inferWorkflow(branch.workflow)

    job.progress = { value: 0, max: 0, label: '上传参考图' }
    const imageFiles = {}
    if (hasImages) {
      for (let index = 0; index < job.images.length; index += 1) {
        const source = job.images[index]
        if (!source) continue
        const read = await readImageInput(source, { workspaceDir })
        const uploaded = await client.uploadImage(read.buffer, `${job.id}_${index + 1}_${read.filename}`)
        imageFiles[`image_${index + 1}`] = uploaded.name
      }
    }
    if (controller.signal.aborted) throw new Error('任务已取消')

    // The prompt is the one value every provider path needs: it arrives as the
    // job's own field, never inside `params`, so it is merged in here instead
    // of relying on the caller.
    const values = { ...(branch.defaults || {}), ...(job.params || {}), prompt: job.prompt }
    if (typeof job.negativePrompt === 'string' && job.negativePrompt !== '') values.negative_prompt = job.negativePrompt
    const applied = applyWorkflow(branch.workflow, spec, values, { imageFiles })
    if (applied.errors.length > 0) {
      throw new Error(`参数不正确：${applied.errors.map((item) => `${item.name} ${item.message}`).join('；')}`)
    }
    job.resolved = applied.resolved

    job.progress = { value: 0, max: 0, label: '提交给 ComfyUI' }
    const submitted = await client.submit(applied.workflow, { clientId: job.id })
    job.comfyPromptId = submitted.promptId

    const timeoutMs = settings.timeoutMs || 900000
    const deadline = Date.now() + timeoutMs
    let entry = null
    while (Date.now() < deadline) {
      if (controller.signal.aborted) throw new Error('任务已取消')
      entry = await client.history(submitted.promptId)
      if (entry) break
      job.progress = { value: 0, max: 0, label: 'ComfyUI 生成中' }
      await sleep(POLL_INTERVAL_MS, controller.signal)
    }
    if (!entry) throw new Error(`等待 ComfyUI 超时（${Math.round(timeoutMs / 1000)} 秒）`)

    const failure = describeHistoryError(entry)
    if (entry.status && entry.status.status_str === 'error') {
      throw new Error(failure || 'ComfyUI 报告任务失败')
    }

    const files = collectOutputs(entry)
    if (files.length === 0) {
      const texts = collectTextOutputs(entry)
      throw new Error(`任务完成但没有可下载的结果${texts.length > 0 ? `：${texts[0].slice(0, 200)}` : ''}`)
    }
    job.progress = { value: 0, max: files.length, label: '下载结果' }
    let index = 0
    for (const file of files) {
      if (controller.signal.aborted) throw new Error('任务已取消')
      const view = await client.view({ filename: file.filename, subfolder: file.subfolder, type: file.type })
      index += 1
      const saved = await this.saveMedia(job, { buffer: view.buffer, mime: view.contentType, index })
      saved.nodeId = file.nodeId
      saved.kind = /^video\//.test(view.contentType) ? 'video' : file.kind
      job.outputs.push(saved)
      job.progress = { value: index, max: files.length, label: '下载结果' }
    }
  }

  /* -------------------------------------------------------------- */
  /* OpenAI-compatible images                                        */
  /* -------------------------------------------------------------- */

  async runOpenAI({ job, provider, model, controller, workspaceDir }) {
    if (model.mediaType === 'video') {
      await this.runOpenAIVideo({ job, provider, model, controller, workspaceDir })
      return
    }
    const settings = model.openai || {}
    const root = apiRoot(provider.baseUrl)
    const headers = { authorization: `Bearer ${provider.apiKey || ''}`, ...parseHeaders(provider.headersJson) }
    const size = job.params?.size || settings.size || '1024x1024'
    const modelId = settings.editModel || settings.model || model.name
    // Volcengine Ark stamps "AI生成" on results unless asked not to.
    const isArk = /\.volces\.com/i.test(root)

    job.progress = { value: 0, max: 0, label: '请求供应商' }
    let result
    if (job.mode === 'edit') {
      if (!Array.isArray(job.images) || job.images.length === 0) throw new Error('编辑模式需要至少一张参考图')
      const reads = []
      for (const source of job.images) reads.push(await readImageInput(source, { workspaceDir }))
      const dataUrls = reads.map((read) => `data:${read.mime};base64,${read.buffer.toString('base64')}`)
      // Volcano Ark (Doubao Seedream) edits on the generation endpoint itself:
      // one `image` string, or an array of 2–14 references. Real OpenAI rejects
      // `image` there, so a 4xx retries its multipart /images/edits endpoint.
      const editBody = {
        model: modelId,
        prompt: job.prompt,
        size,
        n: 1,
        response_format: settings.responseFormat || 'b64_json',
        image: dataUrls.length === 1 ? dataUrls[0] : dataUrls,
      }
      if (isArk) editBody.watermark = false
      const response = await fetchWithTimeout(`${root}/images/generations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(editBody),
        timeoutMs: 300000,
        signal: controller.signal,
      })
      if (response.ok) {
        result = await response.json()
      } else if ([400, 404, 415, 422].includes(response.status)) {
        const firstText = await response.text().catch(() => '')
        const form = new FormData()
        for (const read of reads) {
          form.append('image', new Blob([read.buffer], { type: read.mime }), read.filename)
        }
        form.append('prompt', job.prompt)
        form.append('model', modelId)
        form.append('size', size)
        if (settings.responseFormat) form.append('response_format', settings.responseFormat)
        const retry = await fetchWithTimeout(`${root}/images/edits`, {
          method: 'POST', headers, body: form, timeoutMs: 300000, signal: controller.signal,
        })
        if (!retry.ok) throw new Error(`供应商返回 ${response.status}：${firstText.slice(0, 300)}`)
        result = await retry.json()
      } else {
        throw new Error(`供应商返回 ${response.status}：${(await response.text()).slice(0, 400)}`)
      }
    } else {
      const body = {
        model: modelId,
        prompt: job.prompt,
        size,
        n: 1,
      }
      if (isArk) body.watermark = false
      if (settings.responseFormat) body.response_format = settings.responseFormat
      const response = await fetchWithTimeout(`${root}/images/generations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        timeoutMs: 300000,
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`供应商返回 ${response.status}：${(await response.text()).slice(0, 400)}`)
      result = await response.json()
    }

    const items = Array.isArray(result?.data) ? result.data : []
    if (items.length === 0) throw new Error('供应商没有返回图片数据')
    job.progress = { value: 0, max: items.length, label: '下载结果' }
    let index = 0
    for (const item of items) {
      const value = item?.b64_json || item?.url || item?.image
      if (!value) continue
      const media = await mediaFromValue(value, { signal: controller.signal })
      index += 1
      job.outputs.push(await this.saveMedia(job, { buffer: media.buffer, mime: media.mime, index }))
    }
    if (job.outputs.length === 0) throw new Error('供应商返回的数据里没有可用的图片')
  }

  /**
   * Video generation for OpenAI-compatible suppliers.
   *
   * Create is the OpenAI shape (`POST /v1/videos`), and the body also carries
   * the fields Agnes AI requires (`mode`, `size` like "720P", `aspect_ratio`),
   * so one code path serves both: OpenAI ignores nothing critical here and
   * Agnes rejects a missing `mode`, which is why it is sent when configured.
   * Polling tries the OpenAI `/v1/videos/{id}` first and falls back to Agnes'
   * `/agnesapi?video_id=…&model_name=…`; the finished task may carry a media URL
   * (Agnes) or need `/content` (OpenAI).
   */
  async runOpenAIVideo({ job, provider, model, controller, workspaceDir }) {
    const root = apiRoot(provider.baseUrl)
    const origin = root.replace(/\/v\d+$/, '')
    const headers = { authorization: `Bearer ${provider.apiKey || ''}`, ...parseHeaders(provider.headersJson) }
    const settings = model.openai || {}
    const modelId = settings.model || model.name
    const params = job.params && typeof job.params === 'object' ? job.params : {}
    const isFlash = /flash/i.test(modelId)

    // Reference media: public URLs pass through, local files become data URLs
    // (Agnes accepts both for `images`, `audios`, `videos`, first/last frames).
    const asReference = async (source) => {
      const value = typeof source === 'string' ? source.trim() : ''
      if (/^(https?:|data:)/i.test(value)) return value
      const read = await readImageInput(value, { workspaceDir })
      return `data:${read.mime};base64,${read.buffer.toString('base64')}`
    }
    const collect = async (list) => {
      const out = []
      for (const source of Array.isArray(list) ? list : []) {
        if (typeof source !== 'string' || source.trim() === '') continue
        out.push(await asReference(source))
      }
      return out
    }
    const images = await collect(job.images)
    const audios = await collect(job.audios)
    const videos = await collect(job.videos)
    if (isFlash && (audios.length > 0 || videos.length > 0)) {
      throw new Error('Agnes Video 2.5 Flash 只接受参考图片；参考视频/音频请换成 agnes-video-2.5')
    }
    // Documented caps: 8 images (5 on Flash), 3 audios, 1 video, 12 media total.
    const imageLimit = isFlash ? 5 : 8
    if (images.length > imageLimit) throw new Error(`参考图最多 ${imageLimit} 张`)
    if (audios.length > 3) throw new Error('参考音频最多 3 段')
    if (videos.length > 1) throw new Error('参考视频最多 1 个')
    const mediaCount = images.length + audios.length + videos.length
    if (mediaCount > 12) throw new Error('参考素材总数不能超过 12 个')

    const requestedMode = typeof params.mode === 'string' ? params.mode.trim() : ''
    let mode = requestedMode || settings.videoMode || 'text'
    if (mode !== 'text' && mode !== 'keyframe' && mode !== 'reference') mode = 'text'
    // Any media turns a text request into reference generation; keyframe keeps
    // its first/last frames, and falls back to reference when audio/video (or
    // no image at all) makes a keyframe request impossible.
    if (mode === 'keyframe' && (images.length === 0 || audios.length > 0 || videos.length > 0)) {
      mode = mediaCount > 0 ? 'reference' : 'text'
    }
    if (mode === 'text' && mediaCount > 0) mode = 'reference'
    if (mode === 'reference' && mediaCount === 0) mode = 'text'

    const body = { model: modelId, prompt: job.prompt, mode }
    // Agnes only accepts resolution tiers (720P/1080P/1K/2K); a pixel size
    // carried over from an image model falls back to 720P instead of 400ing.
    const isAgnes = /agnes/i.test(root) || /^agnes-/i.test(modelId)
    const size = typeof settings.size === 'string' ? settings.size.trim() : ''
    if (isAgnes) body.size = /^(720P|1080P|1K|2K)$/i.test(size) ? size.toUpperCase() : '720P'
    else if (size !== '') body.size = size
    if (settings.aspectRatio) body.aspect_ratio = settings.aspectRatio
    if (params && Number.isFinite(Number(params.seconds))) body.seconds = String(params.seconds)
    if (mode === 'keyframe') {
      body.first_frame = images[0]
      if (images[1]) body.last_frame = images[1]
    } else if (mode === 'reference') {
      if (images.length > 0) body.images = images
      if (audios.length > 0) body.audios = audios
      if (videos.length > 0) {
        body.videos = videos.map((url) => ({
          url,
          start_seconds: Number.isFinite(Number(params.startSeconds)) ? Number(params.startSeconds) : 0,
          require_audio: params.requireAudio === true,
        }))
      }
    }

    job.progress = { value: 0, max: 0, label: '提交视频任务' }
    let created = null
    let failureText = ''
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (attempt > 0) await sleep(20000, controller.signal)
      created = await fetchWithTimeout(`${root}/videos`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        timeoutMs: 120000,
        signal: controller.signal,
      })
      if (created.ok) break
      failureText = await created.text().catch(() => '')
      // A free or busy provider answers 503 while its video queue is full;
      // that is transient, so wait a little instead of failing the job.
      if (attempt < 3 && /queue_full|queue is full/i.test(failureText)) {
        job.progress = { value: 0, max: 0, label: `视频队列已满，20 秒后重试（${attempt + 1}/3）` }
        continue
      }
      throw new Error(`供应商返回 ${created.status}：${failureText.slice(0, 300)}`)
    }
    if (!created || !created.ok) {
      throw new Error(`供应商返回 ${created.status}：${failureText.slice(0, 300)}`)
    }
    const task = await created.json().catch(() => null)
    const id = task && (task.video_id || task.id || task.task_id || task.request_id)
    if (typeof id !== 'string' || id === '') {
      throw new Error('提交成功但没有返回视频任务 id')
    }

    const deadline = Date.now() + 900000
    while (Date.now() < deadline) {
      if (controller.signal.aborted) throw new Error('任务已取消')
      await sleep(3000, controller.signal)
      const info = await this.pollVideo({ root, origin, id, modelId, headers, controller })
      if (info === null) continue
      const status = String(info.status || '').toLowerCase()
      job.progress = { value: 0, max: 0, label: `视频生成中${status === '' ? '' : `（${status}）`}` }
      if (status === 'completed' || status === 'succeeded' || status === 'success') {
        const mediaUrl = findMediaUrl(info)
        const media = mediaUrl
          ? await downloadMedia(mediaUrl, { signal: controller.signal })
          : await downloadVideoContent(`${root}/videos/${encodeURIComponent(id)}/content`, headers, controller)
        job.outputs.push(await this.saveMedia(job, { buffer: media.buffer, mime: media.mime, index: 1 }))
        return
      }
      if (status === 'failed' || status === 'error' || status === 'cancelled' || status === 'canceled') {
        throw new Error(`视频任务失败：${status}${info.message ? `（${String(info.message).slice(0, 160)}）` : ''}`)
      }
    }
    throw new Error('等待视频任务超时（15 分钟）')
  }

  /** One poll round for a video task: OpenAI-style first, then Agnes-style. */
  async pollVideo({ root, origin, id, modelId, headers, controller }) {
    const urls = [
      `${root}/videos/${encodeURIComponent(id)}`,
      `${origin}/agnesapi?video_id=${encodeURIComponent(id)}&model_name=${encodeURIComponent(modelId)}`,
      `${origin}/agnesapi?video_id=${encodeURIComponent(id)}`,
    ]
    for (const url of urls) {
      try {
        const response = await fetchWithTimeout(url, { headers, timeoutMs: 30000, signal: controller.signal })
        if (!response.ok) continue
        const info = await response.json().catch(() => null)
        if (info && typeof info === 'object') return info
      } catch {
        // try the next shape
      }
    }
    return null
  }

  /* -------------------------------------------------------------- */
  /* Custom HTTP supplier                                            */
  /* -------------------------------------------------------------- */

  async runHttp({ job, provider, model, controller, workspaceDir }) {
    const settings = model.http || {}
    const hasEditEndpoint = Boolean(settings.edit && settings.edit.url)
    const branch = job.mode === 'edit' ? (hasEditEndpoint ? settings.edit : settings.t2i) : settings.t2i
    if (!branch || !branch.url) {
      throw new Error('这个模型没有配置生成接口')
    }
    const headers = parseHeaders(provider.headersJson)
    if (provider.apiKey) {
      headers.authorization = headers.authorization || `Bearer ${provider.apiKey}`
    }
    const imageDataUrls = []
    if (Array.isArray(job.images)) {
      for (const source of job.images) {
        const read = await readImageInput(source, { workspaceDir })
        imageDataUrls.push(`data:${read.mime};base64,${read.buffer.toString('base64')}`)
      }
    }
    const vars = {
      prompt: escapeJson(job.prompt),
      negative_prompt: escapeJson(job.negativePrompt || job.params?.negative_prompt || ''),
      model: escapeJson(job.params?.model || model.name),
      size: escapeJson(job.params?.size || ''),
      image: imageDataUrls[0] || '',
      image_1: imageDataUrls[0] || '',
      image_2: imageDataUrls[1] || '',
      image_3: imageDataUrls[2] || '',
      image_4: imageDataUrls[3] || '',
      ...Object.fromEntries(Object.entries(job.params || {}).map(([key, value]) => [key, escapeJson(value)])),
    }
    const url = substitute(branch.url, vars)
    const bodyTemplate = (branch.bodyTemplate || '').trim()
    const body = bodyTemplate === '' ? undefined : substitute(bodyTemplate, vars)
    if (!body && (branch.method || 'POST') !== 'GET') {
      throw new Error('自定义接口缺少请求体模板')
    }

    job.progress = { value: 0, max: 0, label: '请求供应商' }
    const timeoutMs = settings.timeoutMs || 300000
    const response = await fetchWithTimeout(url, {
      method: branch.method || 'POST',
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body,
      timeoutMs,
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`供应商返回 ${response.status}：${(await response.text()).slice(0, 400)}`)
    const parsed = await readResponseMedia(response, { signal: controller.signal })

    let media = null
    if (parsed.buffer) {
      media = parsed
    } else if (branch.asyncMode) {
      const submitBody = parsed.json
      const taskId = walkPath(submitBody, branch.taskIdPath || 'id')
        ?? walkPath(submitBody, 'task_id')
        ?? walkPath(submitBody, 'data.task_id')
      if (taskId === undefined || taskId === null) throw new Error('提交成功但响应里没有任务 id（检查「任务 id 路径」）')
      const pollUrl = substitute(branch.pollUrlTemplate || '', { ...vars, task_id: encodeURIComponent(String(taskId)), id: encodeURIComponent(String(taskId)) })
      if (pollUrl === '') throw new Error('异步接口缺少轮询地址模板')
      const doneValues = (branch.doneValues || 'succeeded,success,completed,done')
        .split(',').map((item) => item.trim().toLowerCase()).filter(Boolean)
      const deadline = Date.now() + (branch.pollTimeoutMs || timeoutMs)
      let value
      while (Date.now() < deadline) {
        if (controller.signal.aborted) throw new Error('任务已取消')
        await sleep(branch.pollIntervalMs || 2000, controller.signal)
        const poll = await fetchWithTimeout(pollUrl, { headers, timeoutMs: 60000, signal: controller.signal })
        if (!poll.ok) continue
        const pollBody = await poll.json().catch(() => null)
        if (!pollBody) continue
        const status = String(walkPath(pollBody, branch.statusPath || 'status') ?? '').toLowerCase()
        if (status === '' || !doneValues.includes(status)) continue
        if (['failed', 'error', 'cancelled', 'canceled'].includes(status)) {
          throw new Error(`供应商报告任务失败：${status}`)
        }
        value = walkPath(pollBody, branch.pollResultPath || branch.resultPath)
        break
      }
      if (value === undefined || value === null) throw new Error('轮询超时，没有拿到结果')
      media = await mediaFromValue(value, { signal: controller.signal })
    } else {
      const value = walkPath(parsed.json, branch.resultPath)
      if (value === undefined || value === null) {
        throw new Error(`没能在响应里找到结果（路径「${branch.resultPath || 'data.0.url'}」）`)
      }
      media = await mediaFromValue(value, { signal: controller.signal })
    }

    job.progress = { value: 0, max: 1, label: '下载结果' }
    job.outputs.push(await this.saveMedia(job, { buffer: media.buffer, mime: media.mime, index: 1 }))
  }
}
