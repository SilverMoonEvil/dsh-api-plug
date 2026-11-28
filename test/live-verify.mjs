/**
 * Live verification against the running DSH web host and a running ComfyUI.
 *
 *   node test/live-verify.mjs --base http://127.0.0.1:8080 [--dry]
 *
 *   COMFY_AGENT_DIR=<含 Api/ 与 outputs/ 的 ComfyUI agent 目录>（必填）
 *   COMFY_URL=http://127.0.0.1:8188（可选）
 *
 * It registers a local ComfyUI provider whose model carries both the
 * text-to-image and the edit/reference workflow from a local ComfyUI export directory, then
 * runs one generation of each mode through the plugin's HTTP surface. `--dry`
 * stops after the provider save and the state assertions.
 */
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

const args = process.argv.slice(2)
const dry = args.includes('--dry')
const baseIndex = args.indexOf('--base')
const BASE = baseIndex >= 0 ? args[baseIndex + 1] : (process.env.DSH_BASE || '')
const AGENT_DIR = process.env.COMFY_AGENT_DIR || ''
const COMFY = process.env.COMFY_URL || 'http://127.0.0.1:8188'

if (!BASE || !AGENT_DIR) {
  console.error('用法：node test/live-verify.mjs --base <DSH 地址> [--dry]')
  console.error('需要 COMFY_AGENT_DIR=<含 Api/ 与 outputs/ 的 ComfyUI agent 目录>；可选 COMFY_URL')
  process.exit(2)
}

let failures = 0
function ok(name, detail) {
  console.log(`ok   ${name}${detail ? ` — ${detail}` : ''}`)
}
function fail(name, detail) {
  failures += 1
  console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
}

async function request(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let data = null
  try {
    data = text === '' ? null : JSON.parse(text)
  } catch {
    data = { raw: text }
  }
  return { status: response.status, data }
}

async function firstOutputImage() {
  const { glob } = await import('node:fs/promises')
  for await (const file of glob(`${AGENT_DIR}/outputs/**/*.png`)) {
    const info = await stat(file)
    if (info.size > 100 * 1024) return file
  }
  return null
}

async function waitForJob(id, timeoutMs = 300000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    const { status, data } = await request(`/api-plug/job?id=${encodeURIComponent(id)}`)
    if (status !== 200) return { error: `job query failed: ${status}` }
    last = data.job
    if (last.status === 'success' || last.status === 'error' || last.status === 'canceled') return { job: last }
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  return { error: 'timeout', job: last }
}

/* ---- 1. provider + model with both workflows ---- */
const t2i = JSON.parse(await readFile(join(AGENT_DIR, 'Api/image_qwen_image_2_1_t2i.json'), 'utf8'))
const editWorkflow = JSON.parse(await readFile(join(AGENT_DIR, 'Api/image_qwen_image_2_1_image_more_edit.json'), 'utf8'))

const saved = await request('/api-plug/provider/save', {
  method: 'POST',
  body: {
    id: 'p_local_comfyui',
    name: '本地 ComfyUI',
    kind: 'comfyui',
    enabled: true,
    baseUrl: COMFY,
    models: [{
      id: 'm_qwen_image_21',
      name: 'Qwen Image 2.1',
      mediaType: 'image',
      enabled: true,
      comfy: {
        t2i: { workflow: t2i, sourceName: 'image_qwen_image_2_1_t2i.json' },
        edit: { workflow: editWorkflow, sourceName: 'image_qwen_image_2_1_image_more_edit.json' },
        timeoutMs: 900000,
      },
    }],
  },
})
if (saved.status !== 200) fail('save provider', `${saved.status} ${JSON.stringify(saved.data).slice(0, 300)}`)
else ok('save provider', 'HTTP 200')

const state = await request('/api-plug/state?sessionId=live-verify')
if (state.status !== 200) {
  fail('read state', String(state.status))
} else {
  const provider = state.data.providers?.[0]
  const model = provider?.models?.[0]
  const t2iParams = model?.comfy?.t2i?.paramMap?.params?.map((param) => param.name) || []
  const editParams = model?.comfy?.edit?.paramMap?.params?.map((param) => param.name) || []
  if (!t2iParams.includes('prompt')) fail('t2i params inferred', t2iParams.join(',') || 'none')
  else ok('t2i params inferred', t2iParams.join(', '))
  const editImages = editParams.filter((name) => name.startsWith('image_'))
  if (editImages.length !== 5) fail('edit params inferred', editParams.join(',') || 'none')
  else ok('edit params inferred', editImages.join(', '))
  if (state.data.hasApiKey !== undefined) fail('state leaks api key flag', 'unexpected')
}

const probed = await request('/api-plug/comfy/probe', { method: 'POST', body: { baseUrl: COMFY } })
if (probed.status !== 200) fail('probe comfyui', `${probed.status} ${JSON.stringify(probed.data).slice(0, 200)}`)
else ok('probe comfyui', `v${probed.data.version}, ${probed.data.nodeClasses} node classes`)

if (dry) {
  console.log('\n--dry: stopping before generation')
  process.exit(failures === 0 ? 0 : 1)
}

/* ---- 2. text to image ---- */
const t2iStart = Date.now()
const started = await request('/api-plug/generate', {
  method: 'POST',
  body: {
    modelId: 'm_qwen_image_21',
    mode: 'text2image',
    prompt: '一只橘猫坐在木窗台上，晨光，胶片质感',
    params: { steps: 8, megapixels: 1 },
    sessionId: 'live-verify',
  },
})
if (started.status !== 202) {
  fail('start t2i job', `${started.status} ${JSON.stringify(started.data).slice(0, 300)}`)
} else {
  const { job, error } = await waitForJob(started.data.job.id, 600000)
  if (error || job?.status !== 'success') {
    fail('t2i job', error || job?.error?.message || job?.status)
  } else if (job.resolved?.prompt !== '一只橘猫坐在木窗台上，晨光，胶片质感') {
    fail('t2i prompt reached the workflow', JSON.stringify(job.resolved?.prompt))
  } else {
    const output = job.outputs[0]
    const info = await stat(output.file)
    ok('t2i job', `${Math.round((Date.now() - t2iStart) / 1000)}s, ${Math.round(info.size / 1024)} KB, ${output.mime}`)
    console.log(`     ${output.file}`)
    console.log(`     ${BASE}${output.url}`)
  }
}

/* ---- 3. edit / reference ---- */
const baseImage = await firstOutputImage()
if (!baseImage) {
  console.log('skip edit job — no test image found under COMFY_AGENT_DIR/outputs')
} else {
  const editStart = Date.now()
  const startedEdit = await request('/api-plug/generate', {
    method: 'POST',
    body: {
      modelId: 'm_qwen_image_21',
      mode: 'edit',
      prompt: '把<image1>的背景换成海边黄昏，人物和姿势保持不变',
      images: [baseImage],
      params: { steps: 8 },
      sessionId: 'live-verify',
    },
  })
  if (startedEdit.status !== 202) {
    fail('start edit job', `${startedEdit.status} ${JSON.stringify(startedEdit.data).slice(0, 300)}`)
  } else {
    const { job, error } = await waitForJob(startedEdit.data.job.id, 600000)
    if (error || job?.status !== 'success') {
      fail('edit job', error || job?.error?.message || job?.status)
    } else {
      const output = job.outputs[0]
      const info = await stat(output.file)
      ok('edit job', `${Math.round((Date.now() - editStart) / 1000)}s, ${Math.round(info.size / 1024)} KB, ${output.mime}`)
      console.log(`     ${output.file}`)
    }
  }
}

console.log(failures === 0 ? '\nlive verification passed' : `\n${failures} live check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
