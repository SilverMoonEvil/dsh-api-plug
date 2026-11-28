/**
 * Plugin-owned state: providers, models, the default selection and the
 * per-Session selection.
 *
 * The file lives under the profile's `plugin-data` directory (the convention
 * other installed plugins use) so it survives restarts and upgrades without
 * touching the user's `cordis.patch.yml`. Every write is atomic (tmp file +
 * rename) and serialized, so two Settings saves cannot interleave.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const PACKAGE_NAME = '@local/dsh-api-plug'
const DATA_DIR_NAME = 'dsh-api-plug'

/** Directory this plugin owns for its own data. */
export function pluginDataDir(override) {
  if (typeof override === 'string' && override.trim() !== '') return override.trim()
  const base = process.env.DSH_PROFILE_DIR
    || process.env.DSH_HOME
    || join(homedir(), '.dsh')
  return join(base, 'plugin-data', DATA_DIR_NAME)
}

/** Fresh, empty state. */
export function emptyState() {
  return {
    version: 1,
    defaultModelId: null,
    providers: [],
    selections: {},
  }
}

function pickString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

function pickBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

/** Coerce one stored model; unknown fields are dropped. */
function normalizeModel(raw) {
  const model = raw && typeof raw === 'object' ? raw : {}
  return {
    id: pickString(model.id) || `m_${randomUUID().slice(0, 8)}`,
    name: pickString(model.name) || '未命名模型',
    mediaType: model.mediaType === 'video' ? 'video' : 'image',
    enabled: pickBoolean(model.enabled, true),
    note: pickString(model.note),
    comfy: model.comfy && typeof model.comfy === 'object'
      ? {
        t2i: normalizeWorkflow(model.comfy.t2i),
        edit: normalizeWorkflow(model.comfy.edit),
        video: normalizeWorkflow(model.comfy.video),
        timeoutMs: Number.isFinite(model.comfy.timeoutMs) ? model.comfy.timeoutMs : 900000,
      }
      : null,
    openai: model.openai && typeof model.openai === 'object'
      ? {
        model: pickString(model.openai.model),
        size: pickString(model.openai.size) || '1024x1024',
        editModel: pickString(model.openai.editModel),
        responseFormat: pickString(model.openai.responseFormat) || 'b64_json',
        videoMode: pickString(model.openai.videoMode),
        aspectRatio: pickString(model.openai.aspectRatio),
      }
      : null,
    http: model.http && typeof model.http === 'object'
      ? {
        t2i: normalizeHttpOp(model.http.t2i),
        edit: normalizeHttpOp(model.http.edit),
        timeoutMs: Number.isFinite(model.http.timeoutMs) ? model.http.timeoutMs : 300000,
      }
      : null,
  }
}

function normalizeWorkflow(raw) {
  const wf = raw && typeof raw === 'object' ? raw : null
  if (wf === null) return null
  return {
    workflow: wf.workflow && typeof wf.workflow === 'object' ? wf.workflow : null,
    paramMap: wf.paramMap && typeof wf.paramMap === 'object' ? wf.paramMap : null,
    defaults: wf.defaults && typeof wf.defaults === 'object' ? wf.defaults : null,
    sourceName: pickString(wf.sourceName),
    meta: wf.meta && typeof wf.meta === 'object' ? wf.meta : null,
  }
}

function normalizeHttpOp(raw) {
  const op = raw && typeof raw === 'object' ? raw : null
  if (op === null) return null
  return {
    url: pickString(op.url),
    method: pickString(op.method) || 'POST',
    headersJson: pickString(op.headersJson),
    bodyTemplate: pickString(op.bodyTemplate),
    resultPath: pickString(op.resultPath),
    asyncMode: pickBoolean(op.asyncMode, false),
    taskIdPath: pickString(op.taskIdPath) || 'id',
    pollUrlTemplate: pickString(op.pollUrlTemplate),
    statusPath: pickString(op.statusPath) || 'status',
    doneValues: pickString(op.doneValues) || 'succeeded,success,completed,done',
    pollResultPath: pickString(op.pollResultPath),
    pollIntervalMs: Number.isFinite(op.pollIntervalMs) ? op.pollIntervalMs : 2000,
    pollTimeoutMs: Number.isFinite(op.pollTimeoutMs) ? op.pollTimeoutMs : 300000,
  }
}

function normalizeProvider(raw) {
  const provider = raw && typeof raw === 'object' ? raw : {}
  const kind = provider.kind === 'comfyui' || provider.kind === 'openai' ? provider.kind : 'http'
  return {
    id: pickString(provider.id) || `p_${randomUUID().slice(0, 8)}`,
    name: pickString(provider.name) || '未命名供应商',
    kind,
    enabled: pickBoolean(provider.enabled, true),
    baseUrl: pickString(provider.baseUrl),
    apiKey: pickString(provider.apiKey),
    headersJson: pickString(provider.headersJson),
    note: pickString(provider.note),
    models: Array.isArray(provider.models) ? provider.models.map(normalizeModel) : [],
  }
}

export function normalizeState(raw) {
  const state = raw && typeof raw === 'object' ? raw : {}
  const providers = Array.isArray(state.providers) ? state.providers.map(normalizeProvider) : []
  const selections = {}
  if (state.selections && typeof state.selections === 'object') {
    for (const [sessionId, value] of Object.entries(state.selections)) {
      if (typeof sessionId !== 'string') continue
      // Sessions remember one pick per media type; older files stored a single
      // model id, which is assigned to the slot matching that model's type.
      if (typeof value === 'string') {
        if (value === '') continue
        const owner = providers.find((provider) => provider.models.some((model) => model.id === value))
        const model = owner && owner.models.find((item) => item.id === value)
        selections[sessionId] = { [model && model.mediaType === 'video' ? 'video' : 'image']: value }
        continue
      }
      if (!value || typeof value !== 'object') continue
      const entry = {}
      if (typeof value.image === 'string' && value.image !== '') entry.image = value.image
      if (typeof value.video === 'string' && value.video !== '') entry.video = value.video
      if (Object.keys(entry).length > 0) selections[sessionId] = entry
    }
  }
  return {
    version: 1,
    defaultModelId: typeof state.defaultModelId === 'string' ? state.defaultModelId : null,
    providers,
    selections,
  }
}

/** One session's explicit pick for a media type, or null. */
export function selectionFor(state, sessionId, kind) {
  if (!sessionId || !state || !state.selections) return null
  const entry = state.selections[sessionId]
  if (!entry) return null
  const id = entry[kind === 'video' ? 'video' : 'image']
  return typeof id === 'string' && id !== '' ? id : null
}

/** File-backed state with one serialized writer. */
export class Store {
  constructor({ dir, logger } = {}) {
    this.dir = dir || pluginDataDir()
    this.file = join(this.dir, 'state.json')
    this.logger = logger
    this.state = null
    this.loading = null
    this.writing = Promise.resolve()
  }

  get path() {
    return this.file
  }

  async load() {
    if (this.state !== null) return this.state
    if (this.loading !== null) return this.loading
    this.loading = (async () => {
      try {
        const text = await readFile(this.file, 'utf8')
        this.state = normalizeState(JSON.parse(text))
      } catch (error) {
        if (error && error.code !== 'ENOENT') {
          this.logger?.warn?.(`[dsh-api-plug] cannot read ${this.file}: ${error.message}`)
          // Keep the unreadable file around instead of overwriting it with the
          // empty state on the next save.
          try {
            await rename(this.file, `${this.file}.corrupt-${Date.now()}`)
          } catch {
            // nothing else to do
          }
        }
        this.state = emptyState()
      }
      return this.state
    })()
    try {
      return await this.loading
    } finally {
      this.loading = null
    }
  }

  /** Read-only snapshot; never mutate the returned object. */
  async read() {
    return await this.load()
  }

  /** Replace the whole state (already normalized by the caller or here). */
  async write(next) {
    this.state = normalizeState(next)
    const payload = JSON.stringify(this.state, null, 2)
    const persist = async () => {
      await mkdir(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`
      await writeFile(tmp, payload, 'utf8')
      await rename(tmp, this.file)
    }
    // A rejected write must not poison the queue: the next save still runs.
    const queued = this.writing.catch(() => {}).then(persist)
    this.writing = queued.catch(() => {})
    await queued
    return this.state
  }

  /** Apply a mutator to a copy of the state and persist the result. */
  async update(mutate) {
    const current = await this.load()
    const draft = JSON.parse(JSON.stringify(current))
    const result = await mutate(draft)
    return await this.write(result === undefined ? draft : result)
  }
}
