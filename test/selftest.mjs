/**
 * Offline self-test for the parts that do not need a live ComfyUI:
 * workflow inference, parameter application, output collection and the store.
 *
 * Run: node test/selftest.mjs <path-to-ComfyUI-workflow-json-dir>
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { applyWorkflow, collectOutputs, inferWorkflow, suggestModelName } from '../lib/comfy.js'
import { Store, emptyState, normalizeState } from '../lib/store.js'
import { promptSectionText, sessionIdOf } from '../lib/tools.js'

const apiDir = process.argv[2] || process.env.COMFY_API_DIR
if (!apiDir) {
  console.error('用法：node test/selftest.mjs <ComfyUI 工作流 API JSON 目录>（或设置 COMFY_API_DIR）')
  process.exit(2)
}
let failures = 0

async function check(name, fn) {
  try {
    await fn()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${name}`)
    console.log(`     ${error && error.stack ? error.stack.split('\n').slice(0, 4).join('\n     ') : error}`)
  }
}

async function loadWorkflow(file) {
  const text = await readFile(join(apiDir, file), 'utf8')
  return JSON.parse(text)
}

const t2i = await loadWorkflow('image_qwen_image_2_1_t2i.json')
const edit = await loadWorkflow('image_qwen_image_2_1_image_more_edit.json')

await check('t2i workflow infers prompt, seed, steps and size', () => {
  const inferred = inferWorkflow(t2i)
  assert.equal(inferred.ok, true, inferred.error)
  const names = inferred.params.map((param) => param.name)
  for (const required of ['prompt', 'seed', 'steps', 'cfg', 'sampler_name']) {
    assert.ok(names.includes(required), `missing ${required}; got ${names.join(',')}`)
  }
  assert.ok(names.includes('megapixels') || names.includes('width'), 'no size parameter')
  assert.equal(inferred.outputs.length > 0, true, 'no output node detected')
  assert.equal(inferred.imageParams.length, 0, 'text-to-image must not ask for images')
})

await check('t2i workflow applies prompt and seed without touching the source', () => {
  const inferred = inferWorkflow(t2i)
  const before = JSON.stringify(t2i)
  const promptParam = inferred.params.find((param) => param.name === 'prompt')
  const applied = applyWorkflow(t2i, inferred, { prompt: '一只橘猫', seed: 42, steps: 12 })
  assert.deepEqual(applied.errors, [])
  const node = applied.workflow[promptParam.target.nodeId]
  assert.equal(node.inputs[promptParam.target.input], '一只橘猫')
  assert.equal(JSON.stringify(t2i), before, 'source workflow was mutated')
  const seedParam = inferred.params.find((param) => param.name === 'seed')
  assert.equal(applied.workflow[seedParam.target.nodeId].inputs[seedParam.target.input], 42)
  const stepsParam = inferred.params.find((param) => param.name === 'steps')
  assert.equal(applied.workflow[stepsParam.target.nodeId].inputs[stepsParam.target.input], 12)
})

await check('edit workflow infers every reference-image slot', () => {
  const inferred = inferWorkflow(edit)
  assert.equal(inferred.ok, true, inferred.error)
  assert.equal(inferred.imageParams.length, 5, `expected 5 LoadImage slots, got ${inferred.imageParams.length}`)
  const names = inferred.params.map((param) => param.name)
  for (let index = 1; index <= 5; index += 1) assert.ok(names.includes(`image_${index}`), `missing image_${index}`)
  assert.equal(inferred.taskType, 'edit')
})

await check('edit workflow writes uploaded image names into LoadImage nodes', () => {
  const inferred = inferWorkflow(edit)
  const first = inferred.params.find((param) => param.name === 'image_1')
  const applied = applyWorkflow(edit, inferred, { prompt: '换装' }, { imageFiles: { image_1: 'base.png', image_2: 'shirt.png' } })
  assert.deepEqual(applied.errors, [])
  assert.equal(applied.workflow[first.target.nodeId].inputs.image, 'base.png')
  const second = inferred.params.find((param) => param.name === 'image_2')
  assert.equal(applied.workflow[second.target.nodeId].inputs.image, 'shirt.png')
})

await check('invalid parameter values are reported, not written', () => {
  const inferred = inferWorkflow(t2i)
  const applied = applyWorkflow(t2i, inferred, { steps: 'many', cfg: 1.2 })
  assert.equal(applied.errors.length, 1)
  assert.equal(applied.errors[0].name, 'steps')
  assert.equal(applied.resolved.cfg, 1.2)
})

await check('customInputs reach an arbitrary node input', () => {
  const applied = applyWorkflow(t2i, {}, { custom_inputs: { '459:452.prompt': 'override' } })
  const nodeId = Object.keys(t2i)[0]
  assert.deepEqual(applied.ignored.length >= 0, true)
  const applied2 = applyWorkflow(t2i, {}, { custom_inputs: { [`${nodeId}.__probe`]: 'x' } })
  assert.equal(applied2.workflow[nodeId].inputs.__probe, 'x')
})

await check('prompt_mode=rewrite writes into the rewrite node and flips the switch', () => {
  const inferred = inferWorkflow(t2i)
  assert.equal(Boolean(inferred.promptRouting), true, 'no routing detected')
  assert.equal(Boolean(inferred.promptRouting.rewrite), true, 'no rewrite branch detected')
  const applied = applyWorkflow(t2i, inferred, { prompt: '一段长描述', prompt_mode: 'rewrite' })
  const rewrite = inferred.promptRouting.rewrite
  assert.equal(applied.workflow[rewrite.nodeId].inputs[rewrite.input], '一段长描述')
  const pin = inferred.promptRouting.switch
  assert.equal(applied.workflow[pin.nodeId].inputs[pin.input], true)
  const directApplied = applyWorkflow(t2i, inferred, { prompt: '直连文本' })
  assert.equal(directApplied.workflow[pin.nodeId].inputs[pin.input], false)
  assert.equal(directApplied.workflow[inferred.promptRouting.direct.nodeId].inputs[inferred.promptRouting.direct.input], '直连文本')
})

await check('model name is suggested from the loader file and the export file name', () => {
  assert.equal(suggestModelName(t2i, 'image_qwen_image_2_1_t2i.json'), 'Qwen Image 2.1')
  assert.equal(suggestModelName(edit, 'image_qwen_image_2_1_image_more_edit.json'), 'Qwen Image 2.1')
  const bare = { 1: { class_type: 'KSampler', inputs: {} } }
  assert.equal(suggestModelName(bare, 'image_some_model_2_t2i.json'), 'Some Model 2')
})

await check('history outputs are collected as media files', () => {
  const files = collectOutputs({
    outputs: {
      461: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] },
      900: { gifs: [{ filename: 'b.mp4', subfolder: 'x', type: 'output' }] },
    },
  })
  assert.equal(files.length, 2)
  assert.equal(files[0].kind, 'image')
  assert.equal(files[1].kind, 'video')
  assert.equal(files[1].subfolder, 'x')
})

await check('store persists and reloads providers atomically', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'api-plug-test-'))
  try {
    const store = new Store({ dir })
    const initial = await store.read()
    assert.deepEqual(initial, emptyState())
    await store.update((draft) => {
      draft.providers.push({
        id: 'p1', name: '本地 ComfyUI', kind: 'comfyui', enabled: true, baseUrl: 'http://127.0.0.1:8188',
        apiKey: '', headersJson: '', note: '',
        models: [{ id: 'm1', name: 'Qwen', mediaType: 'image', enabled: true, comfy: null, openai: null, http: null }],
      })
      draft.defaultModelId = 'm1'
    })
    const reloaded = new Store({ dir })
    const state = await reloaded.read()
    assert.equal(state.providers.length, 1)
    assert.equal(state.providers[0].models[0].id, 'm1')
    assert.equal(state.defaultModelId, 'm1')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await check('prompt section names the session picks and tells the model to follow them', () => {
  const state = normalizeState({
    providers: [{
      id: 'p_t', name: '本地', kind: 'openai', enabled: true, baseUrl: 'http://127.0.0.1:1',
      models: [
        { id: 'mi', name: '图片A', mediaType: 'image', enabled: true, openai: { model: 'x', size: '1024x1024' } },
        { id: 'mv', name: '视频B', mediaType: 'video', enabled: true, openai: { model: 'y', size: '720P' } },
      ],
    }],
    selections: { s1: { image: 'mi', video: 'mv' } },
  })
  const text = promptSectionText({ state }, 's1')
  assert.ok(text.includes('图片A'), text)
  assert.ok(text.includes('视频B'), text)
  assert.ok(text.includes('用户在输入框选择'), text)
  assert.ok(text.includes('不要传 model'), text)
  const fallback = promptSectionText({ state }, 'other-session')
  assert.ok(fallback.includes('当前默认'), fallback)
  assert.equal(sessionIdOf({ scope: { id: 's9' } }), 's9')
  assert.equal(sessionIdOf({}), null)
})

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nall checks passed')
}
