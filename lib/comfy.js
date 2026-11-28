/**
 * Local ComfyUI access: a small REST client, plus the workflow inference the
 * Settings page uses to turn an exported API-format workflow into a parameter
 * schema.
 *
 * The shape of this module follows the reference ComfyUI service this
 * plugin was modelled on: workflows are plain API-format JSON, prompts move
 * into a text-encoder node, sampler knobs into the sampler node, reference
 * images into `LoadImage` nodes, and results come back from `/history` and
 * `/view`. Nothing here writes to the ComfyUI installation.
 */

const DEFAULT_TIMEOUT_MS = 30000

export class ComfyError extends Error {
  constructor(message, details = {}) {
    super(message)
    this.name = 'ComfyError'
    if (details.status !== undefined) this.status = details.status
    if (details.type !== undefined) this.type = details.type
    if (details.details !== undefined) this.details = details.details
    if (details.nodeErrors !== undefined) this.nodeErrors = details.nodeErrors
  }
}

export function trimBaseUrl(baseUrl) {
  const value = typeof baseUrl === 'string' ? baseUrl.trim() : ''
  return value === '' ? 'http://127.0.0.1:8188' : value.replace(/\/+$/, '')
}

function messageOf(error) {
  return error && typeof error.message === 'string' ? error.message : String(error)
}

/** One ComfyUI endpoint group. */
export class ComfyClient {
  constructor({ baseUrl, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    this.baseUrl = trimBaseUrl(baseUrl)
    this.timeoutMs = timeoutMs
  }

  url(path) {
    return `${this.baseUrl}${path}`
  }

  async request(path, { method = 'GET', body, headers, timeoutMs, responseType = 'json' } = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs || this.timeoutMs)
    try {
      const response = await fetch(this.url(path), {
        method,
        body,
        headers,
        signal: controller.signal,
      })
      if (!response.ok) {
        let detail = ''
        try {
          detail = await response.text()
        } catch {
          detail = ''
        }
        throw new ComfyError(
          `ComfyUI 返回 ${response.status}（${path}）${detail === '' ? '' : `：${detail.slice(0, 400)}`}`,
          { status: response.status, type: 'http', details: detail.slice(0, 4000) },
        )
      }
      if (responseType === 'buffer') {
        return {
          buffer: Buffer.from(await response.arrayBuffer()),
          contentType: response.headers.get('content-type') || 'application/octet-stream',
        }
      }
      const text = await response.text()
      if (text === '') return null
      try {
        return JSON.parse(text)
      } catch {
        return text
      }
    } catch (error) {
      if (error instanceof ComfyError) throw error
      const reason = error && error.name === 'AbortError'
        ? `请求超时（${Math.round((timeoutMs || this.timeoutMs) / 1000)} 秒）`
        : messageOf(error)
      throw new ComfyError(`无法访问 ComfyUI ${this.baseUrl}：${reason}`, { type: 'network' })
    } finally {
      clearTimeout(timer)
    }
  }

  async systemStats() {
    return await this.request('/system_stats')
  }

  async objectInfo() {
    return await this.request('/object_info')
  }

  async queue() {
    return await this.request('/queue')
  }

  async history(promptId) {
    const data = await this.request(`/history/${encodeURIComponent(promptId)}`)
    if (data && typeof data === 'object' && Object.prototype.hasOwnProperty.call(data, promptId)) {
      return data[promptId]
    }
    return null
  }

  async submit(workflow, { clientId } = {}) {
    let data
    try {
      data = await this.request('/prompt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: workflow, client_id: clientId }),
      })
    } catch (error) {
      if (error instanceof ComfyError && error.details) {
        const parsed = tryParse(error.details)
        if (parsed && parsed.node_errors) {
          const first = Object.values(parsed.node_errors)[0]
          const reason = first && first.errors && first.errors[0] && first.errors[0].message
          throw new ComfyError(
            `ComfyUI 拒绝了工作流${reason ? `：${reason}` : ''}`,
            { status: error.status, type: 'node_errors', nodeErrors: parsed.node_errors },
          )
        }
      }
      throw error
    }
    const promptId = data && (data.prompt_id || data.promptId)
    if (typeof promptId !== 'string') {
      throw new ComfyError('ComfyUI 没有返回 prompt_id，提交未生效', { type: 'bad_response' })
    }
    return { promptId, number: data.number, nodeErrors: data.node_errors }
  }

  async view({ filename, subfolder = '', type = 'output' }) {
    const query = new URLSearchParams({ filename, subfolder, type })
    return await this.request(`/view?${query.toString()}`, { responseType: 'buffer' })
  }

  /** Upload one local image buffer to ComfyUI's input directory. */
  async uploadImage(buffer, filename, { subfolder = '', overwrite = true } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new ComfyError('参考图为空，无法上传', { type: 'bad_image' })
    }
    const boundary = `----dshApiPlug${Date.now().toString(16)}`
    const safeName = sanitizeFilename(filename || 'image.png')
    const parts = []
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="overwrite"\r\n\r\n${overwrite ? 'true' : 'false'}\r\n`))
    if (subfolder !== '') {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="subfolder"\r\n\r\n${subfolder}\r\n`))
    }
    const type = guessImageType(safeName)
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${safeName}"\r\nContent-Type: ${type}\r\n\r\n`))
    parts.push(buffer)
    parts.push(Buffer.from(`\r\n--${boundary}--\r\n`))
    const body = Buffer.concat(parts)
    const data = await this.request('/upload/image', {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body,
      timeoutMs: Math.max(this.timeoutMs, 60000),
    })
    if (!data || typeof data.name !== 'string') {
      throw new ComfyError('ComfyUI 上传参考图失败：响应里没有文件名', { type: 'bad_response' })
    }
    return { name: data.name, subfolder: data.subfolder || '', type: data.type || 'input' }
  }

  async interrupt() {
    try {
      await this.request('/interrupt', { method: 'POST' })
      return true
    } catch {
      return false
    }
  }

  async deleteFromQueue(promptId) {
    try {
      await this.request('/queue', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ delete: [promptId] }),
      })
      return true
    } catch {
      return false
    }
  }
}

function tryParse(text) {
  if (typeof text !== 'string') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function sanitizeFilename(name) {
  const base = String(name).replace(/^.*[\\/]/, '')
  const cleaned = base.replace(/[^\w.\-\u3000-\u9fff() ]+/g, '_').trim()
  return cleaned === '' ? 'image.png' : cleaned.slice(0, 120)
}

function guessImageType(name) {
  const lower = name.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.bmp')) return 'image/bmp'
  return 'image/png'
}

/* ------------------------------------------------------------------ */
/* Workflow inference                                                   */
/* ------------------------------------------------------------------ */

const SAMPLER_CLASSES = new Set([
  'KSampler',
  'KSamplerAdvanced',
  'KSamplerSelect',
  'SamplerCustom',
  'SamplerCustomAdvanced',
  'RandomNoise',
])

const TEXT_ENCODER_HINTS = /(cliptextencode|textencode|text ?encode|t5.*encode|prompt)/i
const IMAGE_OUTPUT_HINTS = /(saveimage|previewimage|saveanimated|imagesave|save ?image)/i
const VIDEO_OUTPUT_HINTS = /(savevideo|savewebm|saveanimatedwebp|videocombine|createvideo|save ?video|mp4|webm)/i

function isLink(value) {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'number'
}

function nodeEntries(workflow) {
  return Object.entries(workflow || {}).filter(([, node]) => node && typeof node === 'object' && node.class_type)
}

function numericId(id) {
  return /^\d+$/.test(id) ? Number(id) : Number.MAX_SAFE_INTEGER
}

function sortedNodeIds(workflow) {
  return Object.keys(workflow || {}).sort((a, b) => numericId(a) - numericId(b) || String(a).localeCompare(String(b)))
}

const TEXT_KEYS = ['text', 'prompt']
const PASS_KEYS = ['source', 'input', 'string', 'conditioning']

/**
 * Walk from one conditioning link to the input a prompt can be written into.
 *
 * Real workflows put the prompt in one of three places, and all three are
 * supported here:
 *  - a literal `text`/`prompt` on a text-encoder node (`CLIPTextEncode`);
 *  - a literal on the `on_false` branch of a switch node, with a rewrite
 *    branch on `on_true` (the Qwen Image 2.1 exports this plugin was modelled
 *    on), which is returned as `rewrite` + `switchPin`;
 *  - behind a pass-through node such as `PreviewAny`, followed by key.
 */
function findTextTarget(workflow, link, depth = 0, seen = new Set()) {
  if (!isLink(link) || depth > 6) return null
  const nodeId = String(link[0])
  if (seen.has(nodeId)) return null
  seen.add(nodeId)
  const node = workflow[nodeId]
  if (!node || typeof node !== 'object') return null
  const inputs = node.inputs || {}

  for (const key of TEXT_KEYS) {
    if (typeof inputs[key] === 'string') return { nodeId, input: key }
  }

  const offKey = Object.keys(inputs).find((key) => /^(on_|is_)?(false|off)$/i.test(key))
  const onKey = Object.keys(inputs).find((key) => /^(on_|is_)?(true|on)$/i.test(key))
  if (offKey && typeof inputs[offKey] === 'string') {
    const switchKey = Object.keys(inputs).find((key) => key === 'switch' || key === 'enabled')
    const rewrite = onKey ? findTextTarget(workflow, inputs[onKey], depth + 1, seen) : null
    return {
      nodeId,
      input: offKey,
      switchPin: switchKey !== undefined && typeof inputs[switchKey] === 'boolean'
        ? { nodeId, input: switchKey }
        : null,
      rewrite: rewrite && rewrite.nodeId !== nodeId ? rewrite : null,
    }
  }

  const classHint = node.class_type || ''
  const keys = [
    ...TEXT_KEYS,
    ...PASS_KEYS,
    ...Object.keys(inputs).filter(() => /switch|preview|encode|text|concat|string/i.test(classHint)),
  ]
  const tried = new Set()
  for (const key of keys) {
    if (tried.has(key)) continue
    tried.add(key)
    const value = inputs[key]
    if (!isLink(value)) continue
    const found = findTextTarget(workflow, value, depth + 1, seen)
    if (found) return found
  }
  return null
}

function findSampler(workflow) {
  const ids = sortedNodeIds(workflow)
  for (const id of ids) {
    const node = workflow[id]
    const cls = node?.class_type || ''
    if (!SAMPLER_CLASSES.has(cls)) continue
    const inputs = node.inputs || {}
    const hasSeed = 'seed' in inputs || 'noise_seed' in inputs
    const hasSteps = 'steps' in inputs
    if (hasSeed && hasSteps) return { nodeId: id, node }
  }
  for (const id of ids) {
    const node = workflow[id]
    const inputs = node?.inputs || {}
    if (('seed' in inputs || 'noise_seed' in inputs) && 'steps' in inputs) return { nodeId: id, node }
  }
  return null
}

function literalInput(node, name, type) {
  const value = node?.inputs?.[name]
  if (value === undefined) return undefined
  if (type === 'int') return Number.isFinite(value) ? value : undefined
  if (type === 'float') return Number.isFinite(value) ? value : undefined
  if (type === 'enum') return typeof value === 'string' ? value : undefined
  return undefined
}

/**
 * Infer the adjustable parameters and the media outputs of one workflow.
 * Best-effort by design: an unusual workflow is corrected through `paramMap`
 * and `customInputs` rather than by editing this function.
 */
export function inferWorkflow(workflow, { objectInfo } = {}) {
  const warnings = []
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
    return { ok: false, error: '工作流 JSON 必须是「API 格式」的对象（每个节点带 class_type）', params: [], outputs: [], warnings }
  }
  const entries = nodeEntries(workflow)
  if (entries.length === 0) {
    return {
      ok: false,
      error: '没有识别到任何带 class_type 的节点：请在 ComfyUI 里用「导出（API）」导出工作流，而不是「导出（UI）」',
      params: [],
      outputs: [],
      warnings,
    }
  }

  const params = []
  const push = (param) => {
    if (!params.some((existing) => existing.name === param.name)) params.push(param)
  }

  const sampler = findSampler(workflow)
  let promptTarget = null
  let negativeTarget = null
  let promptRouting = null
  if (sampler) {
    const inputs = sampler.node.inputs || {}
    const positiveLink = isLink(inputs.positive)
      ? inputs.positive
      : (isLink(inputs.conditioning) ? inputs.conditioning : null)
    const encoderNode = positiveLink ? workflow[String(positiveLink[0])] : null
    promptTarget = positiveLink ? findTextTarget(workflow, positiveLink) : null

    if (encoderNode && typeof encoderNode.inputs?.negative_prompt === 'string') {
      negativeTarget = { nodeId: String(positiveLink[0]), input: 'negative_prompt' }
    }
    if (!negativeTarget && isLink(inputs.negative)) {
      const found = findTextTarget(workflow, inputs.negative)
      if (found && (!promptTarget || found.nodeId !== promptTarget.nodeId || found.input !== promptTarget.input)) {
        negativeTarget = { nodeId: found.nodeId, input: found.input }
      }
    }
    if (promptTarget && promptTarget.switchPin) {
      promptRouting = {
        mode: 'direct',
        direct: { nodeId: promptTarget.nodeId, input: promptTarget.input },
        rewrite: promptTarget.rewrite
          ? { nodeId: promptTarget.rewrite.nodeId, input: promptTarget.rewrite.input }
          : null,
        switch: promptTarget.switchPin,
      }
    }
  }
  if (!promptTarget) {
    for (const id of sortedNodeIds(workflow)) {
      const inputs = workflow[id]?.inputs || {}
      if (typeof inputs.text === 'string') {
        promptTarget = { nodeId: id, input: 'text' }
        break
      }
      if (typeof inputs.prompt === 'string' && TEXT_ENCODER_HINTS.test(workflow[id].class_type || '')) {
        promptTarget = { nodeId: id, input: 'prompt' }
        break
      }
    }
  }

  if (promptTarget) {
    push({
      name: 'prompt',
      type: 'string',
      required: true,
      description: '正向提示词',
      target: promptRouting ? promptRouting.direct : promptTarget,
      default: undefined,
    })
    if (promptRouting?.rewrite) {
      push({
        name: 'prompt_mode',
        type: 'enum',
        required: false,
        options: ['direct', 'rewrite'],
        description: 'direct=直接使用你的提示词（快）；rewrite=先让工作流里的 LLM 扩写再出图（更贴长描述，慢一些）',
        default: 'direct',
      })
    }
  } else {
    warnings.push('没有找到提示词输入节点，生成时只能用 custom_inputs 手动写入。')
  }
  if (negativeTarget) {
    push({
      name: 'negative_prompt',
      type: 'string',
      required: false,
      description: '负向提示词',
      target: negativeTarget,
      default: workflow[negativeTarget.nodeId]?.inputs?.[negativeTarget.input],
    })
  }

  if (sampler) {
    const inputs = sampler.node.inputs || {}
    const seedField = 'seed' in inputs ? 'seed' : ('noise_seed' in inputs ? 'noise_seed' : null)
    if (seedField) {
      push({
        name: 'seed',
        type: 'int',
        required: false,
        autoRandom: true,
        min: 0,
        max: 4294967295,
        description: '随机种子；不传则每次随机',
        target: { nodeId: sampler.nodeId, input: seedField },
        default: Number.isFinite(inputs[seedField]) ? inputs[seedField] : undefined,
      })
    }
    for (const [name, type, description, min, max] of [
      ['steps', 'int', '采样步数', 1, 200],
      ['cfg', 'float', 'CFG 提示词引导强度', 0, 100],
      ['denoise', 'float', '降噪强度', 0, 1],
      ['sampler_name', 'enum', '采样器', undefined, undefined],
      ['scheduler', 'enum', '调度器', undefined, undefined],
    ]) {
      const value = literalInput(sampler.node, name, type)
      if (value === undefined) continue
      const options = enumOptionsFor(`${sampler.node.class_type}.${name}`, objectInfo)
      push({
        name,
        type,
        required: false,
        description,
        min,
        max,
        options,
        target: { nodeId: sampler.nodeId, input: name },
        default: value,
      })
    }
  }

  /* Reference images: LoadImage nodes, ordered by node id. */
  const loadImages = sortedNodeIds(workflow)
    .filter((id) => {
      const cls = workflow[id]?.class_type || ''
      return cls === 'LoadImage' || cls === 'LoadImageMask' || /^LoadImage/.test(cls)
    })
    .map((id) => ({ nodeId: id, cls: workflow[id].class_type }))
  const imageParams = []
  loadImages.forEach((entry, index) => {
    const name = `image_${index + 1}`
    imageParams.push({ name, type: 'image', nodeId: entry.nodeId, cls: entry.cls })
    push({
      name,
      type: 'image',
      required: index === 0,
      description: index === 0 ? '底图 / 第 1 张参考图' : `第 ${index + 1} 张参考图`,
      target: { nodeId: entry.nodeId, input: 'image' },
      default: workflow[entry.nodeId]?.inputs?.image,
    })
  })

  /* Canvas size: a resolution selector first, an empty latent second. */
  const selectorId = sortedNodeIds(workflow).find((id) => /resolution.?selector/i.test(workflow[id]?.class_type || ''))
  if (selectorId) {
    const node = workflow[selectorId]
    const inputs = node.inputs || {}
    if ('megapixels' in inputs && Number.isFinite(inputs.megapixels)) {
      push({
        name: 'megapixels',
        type: 'float',
        required: false,
        min: 0.1,
        max: 8,
        description: '总像素（百万），1 ≈ 1024×1024',
        target: { nodeId: selectorId, input: 'megapixels' },
        default: inputs.megapixels,
      })
    }
    if ('aspect_ratio' in inputs) {
      push({
        name: 'aspect_ratio',
        type: 'enum',
        required: false,
        description: '画幅',
        options: enumOptionsFor(`${node.class_type}.aspect_ratio`, objectInfo) || [
          '1:1 (Square)',
          '2:3 (Portrait Photo)',
          '3:2 (Photo)',
          '3:4 (Portrait)',
          '4:3 (Standard)',
          '9:16 (Vertical)',
          '16:9 (Widescreen)',
          '21:9 (Cinematic)',
        ],
        target: { nodeId: selectorId, input: 'aspect_ratio' },
        default: typeof inputs.aspect_ratio === 'string' ? inputs.aspect_ratio : undefined,
      })
    }
  } else {
    const latentId = sortedNodeIds(workflow).find((id) => {
      const cls = workflow[id]?.class_type || ''
      return /Empty.*Latent/i.test(cls) && Number.isFinite(workflow[id]?.inputs?.width) && Number.isFinite(workflow[id]?.inputs?.height)
    })
    if (latentId) {
      const inputs = workflow[latentId].inputs
      push({
        name: 'width',
        type: 'int',
        required: false,
        min: 64,
        max: 8192,
        step: 8,
        description: '画面宽度',
        target: { nodeId: latentId, input: 'width' },
        default: inputs.width,
      })
      push({
        name: 'height',
        type: 'int',
        required: false,
        min: 64,
        max: 8192,
        step: 8,
        description: '画面高度',
        target: { nodeId: latentId, input: 'height' },
        default: inputs.height,
      })
    }
  }

  /* Batch size, when an empty latent exposes one. */
  const batchId = sortedNodeIds(workflow).find((id) => Number.isFinite(workflow[id]?.inputs?.batch_size))
  if (batchId) {
    push({
      name: 'batch_size',
      type: 'int',
      required: false,
      min: 1,
      max: 8,
      description: '一次生成几张',
      target: { nodeId: batchId, input: 'batch_size' },
      default: workflow[batchId].inputs.batch_size,
    })
  }

  /* Outputs: decide image vs video from the saving node. */
  const outputs = []
  for (const id of sortedNodeIds(workflow)) {
    const node = workflow[id]
    const cls = node.class_type || ''
    if (VIDEO_OUTPUT_HINTS.test(cls)) {
      outputs.push({ nodeId: id, classType: cls, kind: 'video' })
    } else if (IMAGE_OUTPUT_HINTS.test(cls)) {
      outputs.push({ nodeId: id, classType: cls, kind: 'image' })
    }
  }
  if (outputs.length === 0) {
    warnings.push('没有识别到保存/预览输出节点，任务成功后可能拿不到结果。')
  }

  const missingClasses = []
  if (objectInfo && typeof objectInfo === 'object') {
    for (const [id, node] of entries) {
      const cls = node.class_type
      if (!Object.prototype.hasOwnProperty.call(objectInfo, cls)) missingClasses.push(cls)
    }
  }

  return {
    ok: true,
    params,
    imageParams,
    outputs,
    promptRouting,
    missingClasses: [...new Set(missingClasses)],
    taskType: imageParams.length > 0 ? 'edit' : 'text2image',
    warnings,
  }
}

function enumOptionsFor(comboKey, objectInfo) {
  if (!objectInfo || typeof objectInfo !== 'object') return undefined
  // `object_info` groups inputs per node class: { inputs: { sampler_name: [[...]] } }
  const dot = comboKey.lastIndexOf('.')
  const cls = comboKey.slice(0, dot)
  const field = comboKey.slice(dot + 1)
  const info = objectInfo[cls]
  const spec = info?.input?.required?.[field] || info?.input?.optional?.[field]
  const first = Array.isArray(spec) ? spec[0] : undefined
  if (Array.isArray(first) && first.every((item) => typeof item === 'string')) return first
  return undefined
}

function setNodeInput(node, inputPath, value) {
  const inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : (node.inputs = {})
  if (Object.prototype.hasOwnProperty.call(inputs, inputPath)) {
    inputs[inputPath] = value
    return
  }
  if (!inputPath.includes('.')) {
    inputs[inputPath] = value
    return
  }
  const parts = inputPath.split('.').filter((part) => part !== '')
  let cursor = inputs
  for (let index = 0; index < parts.length - 1; index += 1) {
    const key = parts[index]
    if (cursor[key] === null || typeof cursor[key] !== 'object' || Array.isArray(cursor[key])) cursor[key] = {}
    cursor = cursor[key]
  }
  cursor[parts[parts.length - 1]] = value
}

/** Coerce one incoming value against the inferred parameter type. */
function coerceValue(param, raw) {
  if (param.type === 'int') {
    const number = Number(raw)
    if (!Number.isFinite(number)) return { error: `${param.name} 需要整数` }
    const value = Math.round(number)
    if (param.min !== undefined && value < param.min) return { error: `${param.name} 不能小于 ${param.min}` }
    if (param.max !== undefined && value > param.max) return { error: `${param.name} 不能大于 ${param.max}` }
    return { value }
  }
  if (param.type === 'float') {
    const number = Number(raw)
    if (!Number.isFinite(number)) return { error: `${param.name} 需要数字` }
    if (param.min !== undefined && number < param.min) return { error: `${param.name} 不能小于 ${param.min}` }
    if (param.max !== undefined && number > param.max) return { error: `${param.name} 不能大于 ${param.max}` }
    return { value: number }
  }
  if (param.type === 'enum') {
    const text = String(raw)
    if (Array.isArray(param.options) && param.options.length > 0 && !param.options.includes(text)) {
      return { error: `${param.name} 只能是：${param.options.join(' / ')}` }
    }
    return { value: text }
  }
  return { value: raw }
}

/**
 * Apply resolved values to a workflow copy.
 *
 * `spec` is either the stored `paramMap` (`{ prompt: {node, input}, image_1:
 * {node, input}, ... }`) or the inferred `params` array; `values` holds
 * canonical names. `imageFiles` maps `image_N` to names already uploaded to
 * ComfyUI. Unknown keys are reported instead of silently dropped.
 */
export function applyWorkflow(workflow, spec, values, { imageFiles = {} } = {}) {
  const next = JSON.parse(JSON.stringify(workflow || {}))
  const resolved = {}
  const errors = []
  const ignored = []

  const targets = new Map()
  if (Array.isArray(spec?.params)) {
    for (const param of spec.params) targets.set(param.name, param)
  } else if (spec && typeof spec === 'object') {
    for (const [name, target] of Object.entries(spec)) {
      if (target && typeof target === 'object' && typeof target.node === 'string') {
        targets.set(name, { name, type: 'string', target: { nodeId: target.node, input: target.input || 'text' } })
      }
    }
  }

  const skipped = new Set(['custom_inputs', 'wait', 'mode', 'timeoutMs', 'prompt_mode'])

  /* Prompt routing: a switch workflow decides the target from prompt_mode. */
  const routing = spec?.promptRouting
  let promptHandled = false
  if (routing && typeof routing.direct?.nodeId === 'string') {
    const mode = values?.prompt_mode === 'rewrite' && routing.rewrite ? 'rewrite' : 'direct'
    const target = (mode === 'rewrite' ? routing.rewrite : routing.direct) || routing.direct
    if (typeof values?.prompt === 'string' && values.prompt !== '') {
      const node = next[target.nodeId]
      if (node) {
        setNodeInput(node, target.input, values.prompt)
        resolved.prompt = values.prompt
        if (mode === 'rewrite') resolved.prompt_mode = 'rewrite'
        promptHandled = true
      } else {
        errors.push({ name: 'prompt', message: `节点 ${target.nodeId} 不存在` })
      }
    }
    if (routing.switch && typeof routing.switch.nodeId === 'string') {
      const node = next[routing.switch.nodeId]
      if (node) setNodeInput(node, routing.switch.input, mode === 'rewrite')
    }
  }

  for (const [name, raw] of Object.entries(values || {})) {
    if (raw === undefined || raw === null || raw === '') continue
    if (skipped.has(name)) continue
    if (name === 'prompt' && promptHandled) continue
    if (name.startsWith('image_')) continue
    const param = targets.get(name)
    if (!param) {
      ignored.push({ name, reason: '工作流里没有这个参数' })
      continue
    }
    const coerced = coerceValue(param, raw)
    if (coerced.error) {
      errors.push({ name, message: coerced.error })
      continue
    }
    const node = next[param.target.nodeId]
    if (!node) {
      errors.push({ name, message: `节点 ${param.target.nodeId} 不存在` })
      continue
    }
    setNodeInput(node, param.target.input, coerced.value)
    resolved[name] = coerced.value
  }

  for (const [name, file] of Object.entries(imageFiles)) {
    const param = targets.get(name)
    if (!param || typeof file !== 'string' || file === '') continue
    const node = next[param.target.nodeId]
    if (!node) {
      errors.push({ name, message: `图片节点 ${param.target.nodeId} 不存在` })
      continue
    }
    setNodeInput(node, param.target.input || 'image', file)
    resolved[name] = file
  }

  const custom = values?.custom_inputs
  if (custom && typeof custom === 'object') {
    for (const [path, value] of Object.entries(custom)) {
      const dot = path.indexOf('.')
      if (dot <= 0) {
        ignored.push({ name: `custom_inputs.${path}`, reason: '写成 "节点ID.输入名"' })
        continue
      }
      const nodeId = path.slice(0, dot)
      const input = path.slice(dot + 1)
      const node = next[nodeId]
      if (!node) {
        errors.push({ name: `custom_inputs.${path}`, message: `节点 ${nodeId} 不存在` })
        continue
      }
      setNodeInput(node, input, value)
      resolved[`custom_inputs.${path}`] = value
    }
  }

  return { workflow: next, resolved, errors, ignored }
}

/** Collect every media file reference from one `/history` entry. */
export function collectOutputs(historyEntry) {
  const files = []
  const outputs = historyEntry && historyEntry.outputs
  if (!outputs || typeof outputs !== 'object') return files
  for (const [nodeId, value] of Object.entries(outputs)) {
    if (!value || typeof value !== 'object') continue
    for (const [key, list] of Object.entries(value)) {
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (!item || typeof item !== 'object' || typeof item.filename !== 'string') continue
        const kind = key === 'images' ? 'image' : (key === 'gifs' ? 'video' : 'file')
        files.push({
          nodeId,
          filename: item.filename,
          subfolder: item.subfolder || '',
          type: item.type || 'output',
          kind,
        })
      }
    }
  }
  return files
}

/** Best-effort human reason from a failed `/history` entry. */
export function describeHistoryError(entry) {  const messages = entry?.status?.messages
  if (!Array.isArray(messages)) return null
  for (const message of messages) {
    if (!Array.isArray(message)) continue
    if (message[0] === 'execution_error' && message[1] && typeof message[1] === 'object') {
      const detail = message[1]
      const node = detail.node_id ? `节点 ${detail.node_id}` : '某个节点'
      return `${node} 执行失败：${detail.exception_message || detail.exception_type || '未知错误'}`
    }
    if (message[0] === 'execution_interrupted') return '任务被中断'
  }
  return null
}

/** Read the final prompt text a workflow reported back, when it has one. */
export function collectTextOutputs(historyEntry) {
  const texts = []
  const outputs = historyEntry && historyEntry.outputs
  if (!outputs || typeof outputs !== 'object') return texts
  for (const value of Object.values(outputs)) {
    if (!value || typeof value !== 'object') continue
    for (const list of Object.values(value)) {
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (typeof item === 'string') texts.push(item)
      }
    }
  }
  return texts
}

/* ------------------------------------------------------------------ */
/* Naming                                                              */
/* ------------------------------------------------------------------ */

function prettifyModelName(text) {
  return String(text)
    .replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|json)$/i, '')
    .replace(/[-_](uc|fp8|fp16|bf16|int8|int4|nf4|gguf|scaled|convrot|distill)([-_].*)?$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (character) => character.toUpperCase())
}

const MODEL_NAME_KEYS = ['ckpt_name', 'unet_name', 'model_name', 'checkpoint']

/**
 * Suggest a readable model name for one API workflow.
 *
 * The model loader's file name is the best signal (it is what users recognize),
 * and the export file name is the fallback — both are only suggestions the
 * Add-model dialog lets the user edit.
 */
export function suggestModelName(workflow, fileName = '') {
  for (const [, node] of nodeEntries(workflow)) {
    for (const key of MODEL_NAME_KEYS) {
      const value = node.inputs?.[key]
      if (typeof value === 'string' && value.trim() !== '' && !/^(none|null|default)$/i.test(value.trim())) {
        const name = prettifyModelName(value)
        if (name !== '') return name
      }
    }
  }
  if (typeof fileName === 'string' && fileName.trim() !== '') {
    const base = fileName
      .replace(/\.json$/i, '')
      .replace(/^(image|video|img|vid|wf|workflow)[_-]/i, '')
      .replace(/[_-](t2i|txt2img|text2image|i2i|edit|image[_-]?edit.*|more[_-]?edit|reference[_-]?edit|ref|api)$/i, '')
    return prettifyModelName(base)
  }
  return ''
}
