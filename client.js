/**
 * Browser half of the API-plug bundle.
 *
 * Two surfaces, both fed by the Host's `/api-plug` routes:
 *  - a Settings page (settings.section) that manages suppliers, their models,
 *    and — for ComfyUI — the text-to-image and edit/reference workflows of one
 *    model side by side;
 *  - a compact model picker in the composer tool row, so the model used for a
 *    conversation is the model the agent's tool calls run.
 *
 * Plain React without a build step: `React.createElement` only, styles in one
 * scoped stylesheet that uses theme tokens exclusively.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-api-plug',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef } = React

    const NS = 'dsh-api-plug'
    let clientCtx = null
    let localeId = 'zh-CN'

    function readLocale(ctx) {
      try {
        const snapshot = ctx?.locale?.getSnapshot?.() || ctx?.locale?.getLocale?.()
        // Newer hosts expose the active locale as `snapshot.active`; older ones
        // used `snapshot.id`. Accept both so one bundle serves either release.
        const id = snapshot && (typeof snapshot.active === 'string' ? snapshot.active : snapshot.id)
        if (typeof id === 'string' && id !== '') localeId = id
      } catch {
        // keep the previous locale
      }
    }
    const isZh = () => /^zh/i.test(localeId)
    function L(zh, en) {
      return isZh() ? zh : en
    }
    function useLocaleTick() {
      const [, setTick] = useState(0)
      useEffect(() => {
        if (!clientCtx?.locale?.subscribe) return undefined
        return clientCtx.locale.subscribe(() => {
          readLocale(clientCtx)
          setTick((value) => value + 1)
        })
      }, [])
    }

    /* ------------------------------------------------------------------ */
    /* Transport                                                          */
    /* ------------------------------------------------------------------ */

    function endpoint(path) {
      return new URL(`api-plug/${path}`, document.baseURI).href
    }

    async function api(path, options = {}) {
      const { method = 'GET', body } = options
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 20000)
      try {
        const response = await fetch(endpoint(path), {
          method,
          headers: body === undefined ? undefined : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          cache: 'no-store',
          signal: controller.signal,
        })
        const text = await response.text()
        let data = null
        try {
          data = text === '' ? null : JSON.parse(text)
        } catch {
          data = null
        }
        if (!response.ok) {
          throw new Error((data && data.error && data.error.message) || `HTTP ${response.status}`)
        }
        return data
      } catch (error) {
        if (error && error.name === 'AbortError') {
          throw new Error(L('请求超时（20 秒）：确认地址可达后重试', 'Request timed out after 20s — check the address and retry'))
        }
        if (error instanceof TypeError) {
          throw new Error(`${L('请求失败：', 'Request failed: ')}${error.message}`)
        }
        throw error instanceof Error ? error : new Error(String(error))
      } finally {
        clearTimeout(timer)
      }
    }

    const bus = new EventTarget()
    function notifyChanged() {
      bus.dispatchEvent(new Event('changed'))
    }
    function usePluginChanged(handler) {
      const ref = useRef(handler)
      ref.current = handler
      useEffect(() => {
        const listener = () => ref.current()
        bus.addEventListener('changed', listener)
        return () => bus.removeEventListener('changed', listener)
      }, [])
    }

    /* ------------------------------------------------------------------ */
    /* Styles: tokens only, scoped under .apk-                             */
    /* ------------------------------------------------------------------ */

    const CSS = `
.apk-page { height: 100%; overflow-y: auto; box-sizing: border-box; padding: 20px 28px 56px;
  display: flex; flex-direction: column; gap: 14px; color: var(--dsw-alias-label-primary);
  font-size: 13px; line-height: 1.55; }
.apk-h1 { font-size: 16px; font-weight: 600; margin: 0; }
.apk-h2 { font-size: 13px; font-weight: 600; margin: 0; }
.apk-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.apk-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1); padding: 14px 16px; display: flex;
  flex-direction: column; gap: 12px; }
.apk-subcard { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2); padding: 10px 12px; display: flex;
  flex-direction: column; gap: 10px; }
.apk-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.apk-col { display: flex; flex-direction: column; gap: 10px; }
.apk-row { display: flex; gap: 10px; align-items: flex-start; flex-wrap: wrap; }
.apk-row > .apk-field { flex: 1 1 220px; }
.apk-grow { flex: 1 1 auto; min-width: 0; }
.apk-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.apk-label { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.apk-input, .apk-select, .apk-textarea { width: 100%; box-sizing: border-box;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 6px 8px;
  font-size: 13px; font-family: inherit; color-scheme: inherit; }
.apk-select { cursor: pointer; }
.apk-input:focus-visible, .apk-select:focus-visible, .apk-textarea:focus-visible,
.apk-btn:focus-visible, .apk-tab:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px;
  border-color: var(--dsw-alias-brand-primary); }
.apk-toggle input:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.apk-textarea { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px; line-height: 1.45; resize: vertical; }
.apk-btn { border: 1px solid transparent; border-radius: 8px; padding: 5px 12px;
  font-size: 12px; line-height: 1.4; cursor: pointer; font-family: inherit;
  background: var(--dsw-alias-button-tool-bar-fill); color: var(--dsw-alias-label-primary); }
.apk-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.apk-btn:disabled { opacity: .5; cursor: default; }
.apk-btn-primary { background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground); font-weight: 500; }
.apk-btn-primary:hover { background: var(--dsw-alias-button-primary-hover); }
.apk-btn-danger { background: transparent; color: var(--dsw-alias-state-error-primary); }
.apk-btn-danger:hover { background: var(--dsw-alias-interactive-bg-hover-danger); }
.apk-chip { display: inline-flex; align-items: center; gap: 4px; border-radius: 999px;
  padding: 1px 8px; font-size: 11px; white-space: nowrap;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-l1); }
.apk-chip-ok { color: var(--dsw-alias-state-success-primary);
  border-color: var(--dsw-alias-state-success-primary); }
.apk-chip-bad { color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary); }
.apk-tabs { display: flex; gap: 4px; padding: 3px; border-radius: 9px;
  background: var(--dsw-alias-bg-layer-2); align-self: flex-start; }
.apk-tab { border: none; background: transparent; color: var(--dsw-alias-label-secondary);
  padding: 4px 12px; border-radius: 7px; cursor: pointer; font-size: 12px; font-family: inherit; }
.apk-tab[data-active="true"] { background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 1px 2px color-mix(in oklab, var(--dsw-alias-label-primary) 14%, transparent); }
.apk-notice { border-radius: 8px; padding: 8px 10px; font-size: 12px;
  background: var(--dsw-alias-bg-layer-2); }
.apk-notice-ok { color: var(--dsw-alias-state-success-primary); }
.apk-notice-error { color: var(--dsw-alias-state-error-primary); }
.apk-param { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px;
  color: var(--dsw-alias-label-secondary); }
.apk-params { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.apk-divider { height: 1px; background: var(--dsw-alias-border-l1); }
.apk-empty { border: 1px dashed var(--dsw-alias-border-l2); border-radius: 10px;
  padding: 18px; text-align: center; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.apk-picker { display: inline-flex; align-items: center; }
.apk-picker .apk-select { width: auto; max-width: 190px; height: 28px; padding: 0 6px;
  font-size: 12px; background: var(--dsw-alias-button-tool-bar-fill); border-color: transparent; }
.apk-picker .apk-select:hover { background: var(--dsw-alias-interactive-bg-hover); }
.apk-tool { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px;
  padding: 0; border: none; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; }
.apk-tool:hover, .apk-tool[aria-expanded='true'] { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.apk-tool:disabled { opacity: 0.5; cursor: default; }
.apk-toolstate { display: inline-flex; gap: 2px; margin-left: -4px; pointer-events: none; }
.apk-dot { display: inline-block; width: 5px; height: 5px; border-radius: 50%; }
.apk-dot-image { background: var(--dsw-alias-brand-primary); }
.apk-dot-video { background: var(--dsw-alias-state-success-primary); }
.apk-pop { position: fixed; inset: auto; z-index: 1200; margin: 0; padding: 10px; border: none;
  border-radius: 12px; background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary);
  box-shadow: 0 16px 40px color-mix(in oklab, #000 28%, transparent);
  display: flex; flex-direction: column; max-width: min(560px, 92vw); }
.apk-pop[popover]:not(:popover-open) { display: none; }
.apk-pop[popover]:popover-open { display: flex; }
.apk-pop-cols { display: flex; align-items: stretch; }
.apk-pop-col { display: flex; flex-direction: column; gap: 2px; min-width: 210px; max-width: 260px;
  max-height: 260px; overflow-y: auto; padding: 2px 4px; }
.apk-pop-divider { width: 1px; align-self: stretch; margin: 4px 8px; background: var(--dsw-alias-border-l1); }
.apk-pop-title { font-size: 12px; color: var(--dsw-alias-label-secondary); padding: 2px 8px 6px; }
.apk-pickrow { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left;
  padding: 6px 8px; border: none; border-radius: 8px; background: transparent; font-family: inherit;
  font-size: 12px; color: var(--dsw-alias-label-primary); cursor: pointer; }
.apk-pickrow:hover { background: var(--dsw-alias-interactive-bg-hover); }
.apk-pickrow[data-selected='1'] { background: var(--dsw-alias-button-tool-bar-fill); }
.apk-pickrow:disabled { opacity: 0.6; cursor: default; }
.apk-pickrow-main { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.apk-pickrow-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.apk-pickrow-prov { margin-left: auto; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.apk-pickcheck { color: var(--dsw-alias-brand-primary); font-weight: 600; }
.apk-pickempty { padding: 6px 8px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.apk-toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 12px;
  color: var(--dsw-alias-label-secondary); cursor: pointer; }
.apk-toggle input { accent-color: var(--dsw-alias-brand-primary); margin: 0; }
.apk-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.apk-seg { display: inline-flex; gap: 4px; padding: 3px; border-radius: 9px;
  background: var(--dsw-alias-bg-layer-2); align-self: flex-start; }
.apk-seg-btn { border: none; background: transparent; color: var(--dsw-alias-label-secondary);
  padding: 4px 12px; border-radius: 7px; cursor: pointer; font-size: 12px; font-family: inherit; }
.apk-seg-btn[data-active="true"] { background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 1px 2px color-mix(in oklab, var(--dsw-alias-label-primary) 14%, transparent); }
.apk-seg-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.apk-item { display: flex; align-items: center; gap: 10px; padding: 8px 10px;
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2); flex-wrap: wrap; }
.apk-item-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1 1 180px; }
.apk-item-title { font-weight: 600; font-size: 13px; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.apk-item-badges { display: flex; gap: 6px; flex-wrap: wrap; }
.apk-item-actions { display: flex; gap: 6px; }
.apk-dialog { position: fixed; inset: 0; width: 100vw; height: 100vh; max-width: none;
  max-height: none; margin: 0; padding: 24px; border: none; box-sizing: border-box;
  display: flex; align-items: center; justify-content: center; color: var(--dsw-alias-label-primary);
  background: color-mix(in oklab, var(--dsw-alias-bg-base) 62%, transparent); }
.apk-dialog::backdrop { background: transparent; }
.apk-modal { width: min(640px, 100%); max-height: min(780px, calc(100vh - 48px));
  display: flex; flex-direction: column; background: var(--dsw-alias-bg-overlay);
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 14px;
  box-shadow: 0 18px 48px color-mix(in oklab, var(--dsw-alias-label-primary) 18%, transparent); }
.apk-modal-head { display: flex; align-items: center; gap: 8px; padding: 14px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); }
.apk-modal-body { padding: 16px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
.apk-modal-foot { display: flex; gap: 8px; justify-content: flex-end; padding: 12px 16px;
  border-top: 1px solid var(--dsw-alias-border-l1); }
`

    /* ------------------------------------------------------------------ */
    /* Small controls                                                     */
    /* ------------------------------------------------------------------ */

    function Field({ label, hint, children }) {
      return h('label', { className: 'apk-field' },
        label === undefined ? null : h('span', { className: 'apk-label' }, label),
        children,
        hint === undefined ? null : h('span', { className: 'apk-hint' }, hint),
      )
    }

    function TextInput({ value, onChange, placeholder, type = 'text', autoComplete = 'off' }) {
      return h('input', {
        className: 'apk-input',
        type,
        value: value === undefined || value === null ? '' : value,
        placeholder,
        autoComplete,
        onChange,
      })
    }

    function TextArea({ value, onChange, rows = 4, placeholder, spellCheck = false }) {
      return h('textarea', {
        className: 'apk-textarea',
        rows,
        value: value === undefined || value === null ? '' : value,
        placeholder,
        spellCheck,
        onChange,
      })
    }

    function Select({ value, onChange, children, disabled, ...rest }) {
      return h('select', { className: 'apk-select', value, onChange, disabled, ...rest }, children)
    }

    function Toggle({ checked, onChange, label }) {
      return h('label', { className: 'apk-toggle' },
        h('input', { type: 'checkbox', checked: Boolean(checked), onChange: (event) => onChange(event.target.checked) }),
        label === undefined ? null : h('span', null, label),
      )
    }

    function Button({ variant, disabled, onClick, children, title }) {
      const cls = variant === 'primary'
        ? 'apk-btn apk-btn-primary'
        : (variant === 'danger' ? 'apk-btn apk-btn-danger' : 'apk-btn')
      return h('button', { className: cls, disabled, onClick, title, type: 'button' }, children)
    }

    function Chip({ tone, children }) {
      const cls = tone === 'ok' ? 'apk-chip apk-chip-ok' : (tone === 'bad' ? 'apk-chip apk-chip-bad' : 'apk-chip')
      return h('span', { className: cls }, children)
    }

    function Notice({ tone, children }) {
      return h('div', { className: `apk-notice apk-notice-${tone === 'ok' ? 'ok' : 'error'}` }, children)
    }

    /* ------------------------------------------------------------------ */
    /* Settings page                                                      */
    /* ------------------------------------------------------------------ */

    const COMFY_DEFAULT_URL = 'http://127.0.0.1:8188'

    function clone(value) {
      return JSON.parse(JSON.stringify(value))
    }

    function newId(prefix) {
      return `${prefix}_${Date.now().toString(36)}${Math.random().toString(16).slice(2, 6)}`
    }

    function emptyHttpOp() {
      return {
        url: '',
        method: 'POST',
        headersJson: '',
        bodyTemplate: '{\n  "prompt": "{{prompt}}",\n  "model": "{{model}}"\n}',
        resultPath: 'data.0.url',
        asyncMode: false,
        taskIdPath: 'id',
        pollUrlTemplate: '',
        statusPath: 'status',
        doneValues: 'succeeded,success,completed,done',
        pollResultPath: '',
        pollIntervalMs: 2000,
        pollTimeoutMs: 300000,
      }
    }

    function comfyProviderOf(state) {
      return ((state && state.providers) || []).find((provider) => provider.kind === 'comfyui') || null
    }

    function comfyModelsOf(state) {
      const provider = comfyProviderOf(state)
      return provider ? provider.models || [] : []
    }

    function supplierEntriesOf(state) {
      const entries = []
      for (const provider of (state && state.providers) || []) {
        if (provider.kind === 'comfyui') continue
        for (const model of provider.models || []) entries.push({ provider, model })
      }
      return entries
    }

    function normalizeModelName(text) {
      return String(text || '').trim().toLowerCase().replace(/\s+/g, ' ')
    }

    function modelHasT2i(model) {
      if (model.comfy) return Boolean(model.comfy.t2i && model.comfy.t2i.workflow)
      if (model.mediaType === 'video') return false
      if (model.http) return Boolean(model.http.t2i && model.http.t2i.url)
      return Boolean(model.openai)
    }

    function modelHasEdit(model) {
      if (model.comfy) return Boolean(model.comfy.edit && model.comfy.edit.workflow)
      if (model.mediaType === 'video') return false
      if (model.http) return Boolean(model.http.edit && model.http.edit.url)
      return Boolean(model.openai)
    }

    function modelHasVideo(model) {
      if (model.comfy) return Boolean(model.comfy.video && model.comfy.video.workflow)
      return model.mediaType === 'video'
    }

    function ModelBadges({ model, providerKind }) {
      const badges = [h(Chip, { key: 'media' }, model.mediaType === 'video' ? L('视频', 'Video') : L('图片', 'Image'))]
      // Supplier models are classified only as image or video: a supplier
      // endpoint decides for itself whether a prompt or a reference image
      // produces the result, so there is no workflow split to show.
      if (providerKind === 'comfyui' || model.comfy) {
        if (modelHasT2i(model)) badges.push(h(Chip, { key: 't2i', tone: 'ok' }, L('文生图', 'Text-to-image')))
        if (modelHasEdit(model)) badges.push(h(Chip, { key: 'edit', tone: 'ok' }, L('图像编辑', 'Image edit')))
        if (modelHasVideo(model)) badges.push(h(Chip, { key: 'video', tone: 'ok' }, L('文生视频', 'Text-to-video')))
      }
      return h('div', { className: 'apk-item-badges' }, badges)
    }

    function Segmented({ value, options, onChange, ariaLabel }) {
      return h('div', { className: 'apk-seg', role: 'group', 'aria-label': ariaLabel },
        options.map((option) => h('button', {
          key: option.value,
          type: 'button',
          className: 'apk-seg-btn',
          'data-active': value === option.value ? 'true' : 'false',
          onClick: () => onChange(option.value),
        }, option.label)))
    }

    function Modal({ title, onClose, children, footer }) {
      useLocaleTick()
      const hostRef = useRef(null)
      const boxRef = useRef(null)
      useEffect(() => {
        // Capture phase + stopPropagation: the Settings panel registers its own
        // document listener and would otherwise close both layers on one Escape.
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
        document.addEventListener('keydown', onKey, true)
        return () => document.removeEventListener('keydown', onKey, true)
      }, [onClose])
      useEffect(() => {
        const dialog = hostRef.current
        const previous = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        let modal = false
        if (dialog) {
          // A native modal dialog paints in the browser top layer, so this
          // layer no longer races the host Settings dialog's z-index and needs
          // no portal into the document body.
          if (typeof dialog.showModal === 'function') {
            try {
              if (!dialog.open) {
                dialog.showModal()
                modal = true
              }
            } catch {
              modal = false
            }
          }
          if (!dialog.open) dialog.setAttribute('open', '')
        }
        if (boxRef.current && typeof boxRef.current.focus === 'function') boxRef.current.focus()
        return () => {
          document.body.style.overflow = previous
          if (dialog && dialog.open) {
            try {
              if (modal && typeof dialog.close === 'function') dialog.close()
              else dialog.removeAttribute('open')
            } catch {
              dialog.removeAttribute('open')
            }
          }
        }
      }, [])
      return h('dialog', {
        ref: hostRef,
        className: 'apk-dialog',
        'aria-label': title,
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) onClose()
        },
      },
      h('div', {
        ref: boxRef,
        tabIndex: -1,
        className: 'apk-modal',
        role: 'document',
      },
      h('div', { className: 'apk-modal-head' },
        h('h2', { className: 'apk-h2 apk-grow' }, title),
        h(Button, { onClick: onClose, title: L('关闭', 'Close') }, '✕')),
      h('div', { className: 'apk-modal-body' }, children),
      footer === undefined ? null : h('div', { className: 'apk-modal-foot' }, footer)))
    }

    function ModelRow({ name, subtitle, badges, busy, confirming, onEdit, onDeclareDelete, onDelete }) {
      return h('div', { className: 'apk-item' },
        h('div', { className: 'apk-item-main' },
          h('strong', { className: 'apk-item-title', title: name }, name),
          subtitle === undefined || subtitle === '' ? null : h('span', { className: 'apk-hint' }, subtitle)),
        badges,
        h('div', { className: 'apk-item-actions' },
          h(Button, { onClick: onEdit, disabled: busy }, L('编辑', 'Edit')),
          h(Button, {
            variant: 'danger',
            onClick: () => {
              if (confirming) onDelete()
              else onDeclareDelete()
            },
            disabled: busy,
          }, confirming ? L('确认删除', 'Confirm') : L('删除', 'Delete'))))
    }

    function SettingsPage() {
      useLocaleTick()
      const [state, setState] = useState(null)
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [dialog, setDialog] = useState(null)
      const [comfyUrl, setComfyUrl] = useState(COMFY_DEFAULT_URL)
      const [comfyProbe, setComfyProbe] = useState(null)
      const [defaultId, setDefaultId] = useState('')
      const [confirmingKey, setConfirmingKey] = useState('')

      async function reload() {
        try {
          const next = await api('state')
          setState(next)
          setDefaultId(next.defaultModelId || '')
          const provider = (next.providers || []).find((item) => item.kind === 'comfyui')
          if (provider && provider.baseUrl) setComfyUrl(provider.baseUrl)
        } catch (error) {
          setNotice({ tone: 'error', text: error.message })
        }
      }

      useEffect(() => {
        void reload()
      }, [])

      async function postProvider(provider, apiKey) {
        setBusy(provider.id || 'new')
        setNotice(null)
        try {
          const payload = clone(provider)
          delete payload.hasApiKey
          if (apiKey !== undefined) payload.apiKey = apiKey
          const result = await api('provider/save', { method: 'POST', body: payload })
          setState(result.state)
          setDefaultId(result.state.defaultModelId || '')
          notifyChanged()
          return result
        } catch (error) {
          setNotice({ tone: 'error', text: error.message })
          throw error
        } finally {
          setBusy('')
        }
      }

      async function deleteProvider(provider) {
        setBusy(provider.id)
        setNotice(null)
        try {
          const result = await api('provider/delete', { method: 'POST', body: { id: provider.id } })
          setState(result.state)
          notifyChanged()
        } catch (error) {
          setNotice({ tone: 'error', text: error.message })
        } finally {
          setBusy('')
        }
      }

      async function deleteModel(provider, model) {
        const remaining = (provider.models || []).filter((item) => item.id !== model.id)
        if (remaining.length === 0) {
          await deleteProvider(provider)
          return
        }
        try {
          await postProvider({ ...provider, models: remaining })
        } catch {
          // postProvider already surfaced the failure
        }
      }

      function requestDelete(key, action) {
        if (confirmingKey !== key) {
          setConfirmingKey(key)
          return
        }
        setConfirmingKey('')
        void action()
      }

      async function probeComfy() {
        setComfyProbe({ status: 'loading' })
        try {
          const data = await api('comfy/probe', { method: 'POST', body: { baseUrl: comfyUrl } })
          setComfyProbe({ status: 'ok', data })
        } catch (error) {
          setComfyProbe({ status: 'error', message: error.message })
        }
      }

      async function saveComfyConnection() {
        const provider = comfyProviderOf(state)
        const baseUrl = (comfyUrl || '').trim() || COMFY_DEFAULT_URL
        const next = provider
          ? { ...provider, baseUrl }
          : {
            id: newId('p'),
            name: '本地 ComfyUI',
            kind: 'comfyui',
            enabled: true,
            baseUrl,
            hasApiKey: false,
            headersJson: '',
            note: '',
            models: [],
          }
        try {
          await postProvider(next)
          setNotice({ tone: 'ok', text: L('ComfyUI 地址已保存', 'ComfyUI address saved') })
        } catch {
          // postProvider already surfaced the failure
        }
      }

      async function setDefault(modelId) {
        setDefaultId(modelId)
        try {
          const result = await api('default', { method: 'POST', body: { modelId } })
          setState(result.state)
          setDefaultId(result.state.defaultModelId || '')
          notifyChanged()
        } catch (error) {
          setNotice({ tone: 'error', text: error.message })
          setDefaultId(state && state.defaultModelId ? state.defaultModelId : '')
        }
      }

      const comfyProvider = comfyProviderOf(state)
      const comfyModels = comfyModelsOf(state)
      const suppliers = supplierEntriesOf(state)
      const models = (state && state.models) || []
      const imageModels = models.filter((model) => model.mediaType !== 'video')
      const videoModels = models.filter((model) => model.mediaType === 'video')

      return h('div', { className: 'apk-page' },
        h('style', null, CSS),
        h('h1', { className: 'apk-h1' }, L('API 接入：图片与视频模型', 'API plug: image and video models')),
        h('p', { className: 'apk-hint' }, L(
          '在下面接入图片/视频模型。ComfyUI 下同一个模型可以同时挂「文生图」和「图像编辑」两套工作流；配好后在输入框左侧选模型，agent 就会用它生成。',
          'Connect image and video models below. Under ComfyUI one model can carry both a text-to-image and an image-edit workflow; afterwards pick it in the composer and the agent generates with it.',
        )),

        notice === null ? null : h(Notice, { tone: notice.tone }, notice.text),

        h('section', { className: 'apk-card' },
          h('div', { className: 'apk-head' },
            h('h2', { className: 'apk-h2' }, L('默认模型', 'Default model')),
            h('span', { className: 'apk-hint apk-grow' }, L('新会话没有单独选择时使用它', 'Used when a session has no pick of its own'))),
          models.length === 0
            ? h('p', { className: 'apk-hint' }, L('还没有模型：先在下面添加。', 'No models yet: add one below.'))
            : h(Select, {
              value: defaultId,
              onChange: (event) => setDefault(event.target.value),
              'aria-label': L('默认图片/视频模型', 'Default image and video model'),
            },
            h('option', { value: '' }, L('跟随第一个可用模型', 'First available model')),
            imageModels.length > 0
              ? h('optgroup', { label: L('图片模型', 'Image models') },
                imageModels.map((model) => h('option', { key: model.id, value: model.id }, `${model.name} · ${model.providerName}`)))
              : null,
            videoModels.length > 0
              ? h('optgroup', { label: L('视频模型', 'Video models') },
                videoModels.map((model) => h('option', { key: model.id, value: model.id }, `${model.name} · ${model.providerName}`)))
              : null,
            )),

        h('section', { className: 'apk-card' },
          h('div', { className: 'apk-head' },
            h('h2', { className: 'apk-h2' }, 'ComfyUI'),
            h('span', { className: 'apk-hint apk-grow' }, L('本地工作流；一个模型可同时有文生图与图像编辑', 'Local workflows; one model may carry both')),
            h(Button, {
              variant: 'primary',
              onClick: () => setDialog({ type: 'comfy' }),
              children: `+ ${L('添加模型', 'Add model')}`,
            })),
          h('div', { className: 'apk-row' },
            h(Field, { label: L('ComfyUI 地址', 'ComfyUI address') },
              h(TextInput, {
                value: comfyUrl,
                placeholder: COMFY_DEFAULT_URL,
                onChange: (event) => setComfyUrl(event.target.value),
              })),
            h(Button, {
              onClick: probeComfy,
              disabled: comfyProbe !== null && comfyProbe.status === 'loading',
              children: comfyProbe !== null && comfyProbe.status === 'loading' ? L('探测中…', 'Probing…') : L('探测', 'Probe'),
            }),
            h(Button, { onClick: saveComfyConnection, children: L('保存地址', 'Save address') })),
          comfyProbe === null || comfyProbe.status !== 'error' ? null : h(Notice, { tone: 'error' }, comfyProbe.message),
          comfyProbe === null || comfyProbe.status !== 'ok'
            ? null
            : h('div', { className: 'apk-params' },
              h(Chip, { tone: 'ok' }, L('已连接', 'Connected')),
              comfyProbe.data.version ? h('span', { className: 'apk-param' }, `ComfyUI ${comfyProbe.data.version}`) : null,
              comfyProbe.data.nodeClasses ? h('span', { className: 'apk-param' }, `${comfyProbe.data.nodeClasses} ${L('个节点类', 'node classes')}`) : null,
              comfyProbe.data.queue ? h('span', { className: 'apk-param' }, `${L('队列', 'queue')} ${comfyProbe.data.queue.running}/${comfyProbe.data.queue.pending}`) : null),
          comfyModels.length === 0
            ? h('p', { className: 'apk-hint' }, L('还没有 ComfyUI 模型：点右上角「添加模型」，导入导出的工作流 JSON。', 'No ComfyUI models yet: use “Add model” and import an exported workflow JSON.'))
            : comfyModels.map((model) => h(ModelRow, {
              key: model.id,
              name: model.name,
              subtitle: [
                model.comfy && model.comfy.t2i && model.comfy.t2i.sourceName,
                model.comfy && model.comfy.edit && model.comfy.edit.sourceName,
                model.comfy && model.comfy.video && model.comfy.video.sourceName,
              ].filter(Boolean).join(' · '),
              badges: h(ModelBadges, { model, providerKind: 'comfyui' }),
              busy: comfyProvider !== null && busy === comfyProvider.id,
              confirming: confirmingKey === `comfy:${model.id}`,
              onEdit: () => {
                setConfirmingKey('')
                setDialog({ type: 'comfy', modelId: model.id })
              },
              onDeclareDelete: () => setConfirmingKey(`comfy:${model.id}`),
              onDelete: () => {
                setConfirmingKey('')
                void deleteModel(comfyProvider, model)
              },
            }))),

        h('section', { className: 'apk-card' },
          h('div', { className: 'apk-head' },
            h('h2', { className: 'apk-h2' }, L('供应商', 'Suppliers')),
            h('span', { className: 'apk-hint apk-grow' }, L('OpenAI 兼容 / 自定义 HTTP；添加模型时一起填接口与 API Key', 'OpenAI-compatible or custom HTTP; the Add-model dialog also fills the endpoint and API key')),
            h(Button, {
              variant: 'primary',
              onClick: () => setDialog({ type: 'supplier' }),
              children: `+ ${L('添加模型', 'Add model')}`,
            })),
          suppliers.length === 0
            ? h('p', { className: 'apk-hint' }, L('还没有供应商模型。', 'No supplier models yet.'))
            : suppliers.map(({ provider, model }) => h(ModelRow, {
              key: `${provider.id}:${model.id}`,
              name: model.name,
              subtitle: `${provider.name || L('未命名供应商', 'Untitled supplier')} · ${provider.kind === 'openai' ? 'OpenAI' : 'HTTP'}`,
              badges: h(ModelBadges, { model, providerKind: provider.kind }),
              busy: busy === provider.id,
              confirming: confirmingKey === `sup:${provider.id}:${model.id}`,
              onEdit: () => {
                setConfirmingKey('')
                setDialog({ type: 'supplier', providerId: provider.id, modelId: model.id })
              },
              onDeclareDelete: () => setConfirmingKey(`sup:${provider.id}:${model.id}`),
              onDelete: () => {
                setConfirmingKey('')
                void deleteModel(provider, model)
              },
            }))),

        h('p', { className: 'apk-hint' }, L(
          'ComfyUI 工作流请在 ComfyUI 里用「工作流 → 导出（API）」导出（节点带 class_type）；同一个模型的两套工作流用同一个名称保存即可合并成一条。',
          'Export ComfyUI workflows with “Workflow → Export (API)” (nodes carry class_type). Save both workflows of one model under the same name to merge them into one row.',
        )),
        state !== null && state.dataDir ? h('p', { className: 'apk-hint apk-mono' }, state.dataDir) : null,

        dialog === null
          ? null
          : dialog.type === 'comfy'
            ? h(ComfyModelDialog, {
              state,
              comfyUrl,
              modelId: dialog.modelId,
              onClose: () => setDialog(null),
              onSaved: async () => {
                setDialog(null)
                await reload()
                setNotice({ tone: 'ok', text: L('已保存', 'Saved') })
              },
            })
            : h(SupplierModelDialog, {
              state,
              providerId: dialog.providerId,
              modelId: dialog.modelId,
              onClose: () => setDialog(null),
              onSaved: async () => {
                setDialog(null)
                await reload()
                setNotice({ tone: 'ok', text: L('已保存', 'Saved') })
              },
            }),
      )
    }

    function ComfyModelDialog({ state, comfyUrl, modelId, onClose, onSaved }) {
      useLocaleTick()
      const provider = comfyProviderOf(state)
      const models = provider ? provider.models || [] : []
      const editing = modelId ? models.find((model) => model.id === modelId) || null : null

      const [mediaType, setMediaType] = useState(editing ? editing.mediaType : 'image')
      const [mode, setMode] = useState(() => {
        const comfy = editing && editing.comfy ? editing.comfy : null
        if (!comfy) return 't2i'
        if (comfy.t2i && comfy.t2i.workflow) return 't2i'
        if (comfy.video && comfy.video.workflow) return 'video'
        return 'edit'
      })
      const [name, setName] = useState(editing ? editing.name : '')
      const [fileName, setFileName] = useState('')
      const [jsonText, setJsonText] = useState('')
      const [targetId, setTargetId] = useState(editing ? editing.id : '')
      const [analysis, setAnalysis] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const [nameTouched, setNameTouched] = useState(Boolean(editing))
      const [confirmReplace, setConfirmReplace] = useState(false)
      const fileRef = useRef(null)

      useEffect(() => {
        if (!editing) return
        const branch = editing.comfy ? editing.comfy[mode] : null
        setJsonText(branch && branch.workflow ? JSON.stringify(branch.workflow, null, 2) : '')
        setFileName(branch && branch.sourceName ? branch.sourceName : '')
        setAnalysis(branch && branch.meta
          ? {
            name: editing.name,
            inferred: {
              params: branch.meta.params || [],
              outputs: branch.meta.outputs || [],
              missingClasses: branch.meta.missingClasses || [],
              warnings: branch.meta.warnings || [],
            },
          }
          : null)
        setConfirmReplace(false)
        setError('')
      }, [mode, modelId])

      async function handleFile(event) {
        const file = event.target.files && event.target.files[0]
        event.target.value = ''
        if (!file) return
        let text = ''
        try {
          text = await file.text()
        } catch (readError) {
          setError(readError && readError.message ? readError.message : String(readError))
          return
        }
        setFileName(file.name)
        setJsonText(text)
        setAnalysis(null)
        setError('')
        setBusy(true)
        try {
          const result = await api('comfy/analyze', {
            method: 'POST',
            body: { baseUrl: comfyUrl, fileName: file.name, workflowText: text },
          })
          if (result.ok === false) {
            setError(result.error || L('这个工作流不能用', 'This workflow cannot be used'))
            return
          }
          setAnalysis(result)
          if (!nameTouched && result.name) setName(result.name)
          if (!editing) {
            if (result.mediaType === 'video') {
              setMediaType('video')
              setMode('video')
            } else if (result.suggestedMode === 'edit') {
              setMode('edit')
            }
            const wanted = normalizeModelName(result.name)
            if (wanted !== '') {
              const match = models.find((model) => normalizeModelName(model.name) === wanted && model.id !== modelId)
              if (match) setTargetId(match.id)
            }
          }
        } catch (analyzeError) {
          setError(analyzeError && analyzeError.message ? analyzeError.message : String(analyzeError))
        } finally {
          setBusy(false)
        }
      }

      async function submit() {
        if (jsonText.trim() === '') {
          setError(L('先导入或粘贴一个工作流 JSON', 'Import or paste a workflow JSON first'))
          return
        }
        let workflow = null
        try {
          workflow = JSON.parse(jsonText)
        } catch (parseError) {
          setError(`${L('工作流 JSON 无效：', 'Invalid workflow JSON: ')}${parseError.message}`)
          return
        }
        if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
          setError(L('工作流必须是「API 格式」的对象', 'The workflow must be an API-format object'))
          return
        }
        if (!Object.values(workflow).some((node) => node && typeof node === 'object' && typeof node.class_type === 'string')) {
          setError(L(
            '这份 JSON 不是「API 格式」：请在 ComfyUI 里用「工作流 → 导出（API）」再导出',
            'This is not an API-format workflow: export it with “Workflow → Export (API)”',
          ))
          return
        }
        const finalName = name.trim() || (analysis && analysis.name) || L('未命名模型', 'Untitled model')
        setBusy(true)
        setError('')
        try {
          const providerNext = provider
            ? clone(provider)
            : {
              id: newId('p'),
              name: '本地 ComfyUI',
              kind: 'comfyui',
              enabled: true,
              baseUrl: (comfyUrl || '').trim() || COMFY_DEFAULT_URL,
              hasApiKey: false,
              headersJson: '',
              note: '',
              models: [],
            }
          const nextModels = clone(providerNext.models || [])
          let target = null
          if (editing) target = nextModels.find((model) => model.id === editing.id) || null
          else if (targetId !== '') target = nextModels.find((model) => model.id === targetId) || null
          if (target === null && !editing && targetId === '') {
            const wanted = normalizeModelName(finalName)
            target = nextModels.find((model) => normalizeModelName(model.name) === wanted) || null
          }
          if (editing && target === null) {
            setError(L('这个模型已经不存在了，关闭对话框后重试', 'This model no longer exists; close this dialog and retry'))
            return
          }
          const existingBranch = target !== null && target.comfy ? target.comfy[mode] : null
          if (existingBranch && existingBranch.workflow && !confirmReplace) {
            setConfirmReplace(true)
            setError(L(
              '这个模型已经有这套工作流：再点一次「保存」会替换它',
              'This model already has this workflow; press Save again to replace it',
            ))
            return
          }
          const branch = { workflow, paramMap: null, defaults: null, sourceName: fileName || '', meta: null }
          const resolvedMediaType = mode === 'video' ? 'video' : mediaType
          if (target === null) {
            nextModels.push({
              id: newId('m'),
              name: finalName,
              mediaType: resolvedMediaType,
              enabled: true,
              note: '',
              comfy: {
                t2i: mode === 't2i' ? branch : null,
                edit: mode === 'edit' ? branch : null,
                video: mode === 'video' ? branch : null,
                timeoutMs: 900000,
              },
              openai: null,
              http: null,
            })
          } else {
            target.comfy = target.comfy || { t2i: null, edit: null, video: null, timeoutMs: 900000 }
            target.comfy[mode] = branch
            target.mediaType = resolvedMediaType
            if (editing) target.name = finalName
          }
          const result = await api('provider/save', {
            method: 'POST',
            body: { ...providerNext, models: nextModels },
          })
          await onSaved(result)
        } catch (saveError) {
          setError(saveError && saveError.message ? saveError.message : String(saveError))
        } finally {
          setBusy(false)
        }
      }

      const inspected = analysis && analysis.inferred ? analysis.inferred : null
      const inspectedParams = inspected
        ? (inspected.params || []).map((param) => (typeof param === 'string' ? param : param && param.name)).filter(Boolean)
        : []
      const inspectedOutputs = inspected ? inspected.outputs || [] : []
      const inspectedMissing = inspected ? inspected.missingClasses || [] : []
      const inspectedWarnings = inspected ? inspected.warnings || [] : []

      return h(Modal, {
        title: editing ? L('编辑 ComfyUI 模型', 'Edit ComfyUI model') : L('添加 ComfyUI 模型', 'Add ComfyUI model'),
        onClose,
        footer: h(React.Fragment, null,
          h(Button, { onClick: onClose, children: L('取消', 'Cancel') }),
          h(Button, { variant: 'primary', onClick: submit, disabled: busy, children: busy ? L('保存中…', 'Saving…') : L('保存', 'Save') })),
      },
      h(Field, { label: L('产出类型', 'Output type') },
        h(Segmented, {
          value: mediaType,
          options: [
            { value: 'image', label: L('图片', 'Image') },
            { value: 'video', label: L('视频', 'Video') },
          ],
          onChange: setMediaType,
          ariaLabel: L('产出类型', 'Output type'),
        })),
      h(Field, { label: L('模型名称', 'Model name'), hint: L('从工作流的模型文件自动识别，可改', 'Detected from the workflow; edit if needed') },
        h(TextInput, {
          value: name,
          placeholder: L('例如 Qwen Image 2.1', 'e.g. Qwen Image 2.1'),
          onChange: (event) => {
            setName(event.target.value)
            setNameTouched(true)
          },
        })),
      h(Field, {
        label: L('这套 JSON 属于哪个工作流', 'Which workflow is this JSON'),
        hint: L('同一个模型先导入文生图、再导入图像编辑或视频，会合并成一条', 'Import text-to-image, then image-edit or video for the same model to merge them'),
      },
      h(Segmented, {
        value: mode,
        options: [
          { value: 't2i', label: L('文生图', 'Text-to-image') },
          { value: 'edit', label: L('图像编辑 / 参考生图', 'Image edit / reference') },
          { value: 'video', label: L('视频', 'Video') },
        ],
        onChange: (next) => {
          setMode(next)
          setConfirmReplace(false)
          if (next === 'video') setMediaType('video')
        },
        ariaLabel: L('工作流类型', 'Workflow kind'),
      })),
      h(Field, {
        label: L('工作流 JSON', 'Workflow JSON'),
        hint: L('「工作流 → 导出（API）」得到的那种（节点带 class_type）', 'The file from “Workflow → Export (API)” — nodes carry class_type'),
      },
      h('div', { className: 'apk-col' },
        h('div', { className: 'apk-row' },
          h(Button, { onClick: () => fileRef.current && fileRef.current.click(), children: L('选择 JSON 文件', 'Choose JSON file') }),
          h(Button, { onClick: () => { setJsonText(''); setFileName(''); setAnalysis(null); setError('') }, children: L('清空', 'Clear') }),
          fileName === '' ? null : h('span', { className: 'apk-param' }, fileName)),
        h('input', {
          ref: fileRef,
          type: 'file',
          accept: '.json,application/json',
          style: { display: 'none' },
          onChange: handleFile,
        }),
        h(TextArea, {
          rows: 8,
          value: jsonText,
          placeholder: L('也可以直接粘贴 JSON', 'Or paste the JSON here'),
          onChange: (event) => {
            setJsonText(event.target.value)
            setAnalysis(null)
            setError('')
          },
        }))),
      inspected === null
        ? null
        : h('div', { className: 'apk-params' },
          h(Chip, null, `${inspectedParams.length} ${L('个参数', 'params')}`),
          inspectedParams.slice(0, 12).map((paramName) => h('span', { key: paramName, className: 'apk-param' }, paramName)),
          inspectedOutputs.length > 0
            ? h(Chip, { tone: 'ok' }, [...new Set(inspectedOutputs.map((output) => output.kind))].join(' / '))
            : null,
          inspectedMissing.length > 0
            ? h(Chip, { tone: 'bad' }, L('缺少节点：', 'Missing nodes: ') + inspectedMissing.join(', '))
            : null,
          inspectedWarnings.map((warning) => h('p', { key: warning, className: 'apk-hint' }, warning))),
      editing
        ? h('p', { className: 'apk-hint' }, L(
          `保存后会用这份 JSON 替换「${mode === 't2i' ? '文生图' : (mode === 'video' ? '视频' : '图像编辑')}」工作流。`,
          'Saving replaces this workflow on the model.',
        ))
        : h(Field, { label: L('归属模型', 'Attach to model'), hint: L('同名会自动合并到已有模型', 'A matching name merges into the existing model') },
          h(Select, { value: targetId, onChange: (event) => setTargetId(event.target.value) },
            h('option', { value: '' }, L('新建模型', 'New model')),
            models.map((model) => h('option', { key: model.id, value: model.id },
              `${L('合并到', 'Merge into')}：${model.name} #${String(model.id).slice(-4)}`)))),
      error === '' ? null : h(Notice, { tone: 'error' }, error),
      )
    }

    function SupplierModelDialog({ state, providerId, modelId, onClose, onSaved }) {
      useLocaleTick()
      const suppliers = ((state && state.providers) || []).filter((provider) => provider.kind !== 'comfyui')
      const editingProvider = providerId ? suppliers.find((provider) => provider.id === providerId) || null : null
      const editingModel = editingProvider && modelId
        ? (editingProvider.models || []).find((model) => model.id === modelId) || null
        : null

      const [supplierId, setSupplierId] = useState(editingProvider ? editingProvider.id : '')
      const [isNewSupplier, setIsNewSupplier] = useState(!editingProvider)
      const [supplierName, setSupplierName] = useState(editingProvider ? editingProvider.name : '')
      const [kind, setKind] = useState(editingProvider ? editingProvider.kind : 'openai')
      const [baseUrl, setBaseUrl] = useState(editingProvider ? editingProvider.baseUrl : '')
      const [apiKey, setApiKey] = useState(undefined)
      const [headersJson, setHeadersJson] = useState(editingProvider ? editingProvider.headersJson : '')
      const [mode, setMode] = useState(editingModel ? 'manual' : 'fetch')
      const [fetched, setFetched] = useState([])
      const [fetching, setFetching] = useState(false)
      const [fetchInfo, setFetchInfo] = useState('')
      const [modelName, setModelName] = useState(editingModel ? editingModel.name : '')
      const [mediaType, setMediaType] = useState(editingModel ? editingModel.mediaType : 'image')
      const [openai, setOpenai] = useState(editingModel && editingModel.openai
        ? clone(editingModel.openai)
        : { model: '', size: '1024x1024', editModel: '', responseFormat: 'b64_json' })
      const [httpOps, setHttpOps] = useState(editingModel && editingModel.http
        ? clone(editingModel.http)
        : { t2i: emptyHttpOp(), edit: null, timeoutMs: 300000 })
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)

      function pickSupplier(id) {
        setFetched([])
        setFetchInfo('')
        setError('')
        setSupplierId(id)
        if (id === '') {
          setIsNewSupplier(true)
          setSupplierName('')
          setKind('openai')
          setBaseUrl('')
          setHeadersJson('')
          setApiKey(undefined)
          setMediaType('image')
          return
        }
        const provider = suppliers.find((item) => item.id === id)
        if (!provider) return
        setIsNewSupplier(false)
        setSupplierName(provider.name)
        setKind(provider.kind)
        setBaseUrl(provider.baseUrl)
        setHeadersJson(provider.headersJson)
        setApiKey(undefined)
      }

      const currentProvider = isNewSupplier ? null : suppliers.find((provider) => provider.id === supplierId) || null
      const providerKind = currentProvider ? currentProvider.kind : kind
      const hasSavedKey = Boolean(currentProvider && currentProvider.hasApiKey)
      const selectedCount = fetched.filter((row) => row.selected).length

      function buildProvider() {
        const provider = currentProvider
          ? clone(currentProvider)
          : {
            id: newId('p'),
            name: L('新供应商', 'New supplier'),
            kind,
            enabled: true,
            baseUrl: '',
            hasApiKey: false,
            headersJson: '',
            note: '',
            models: [],
          }
        if (isNewSupplier) provider.kind = kind
        provider.name = supplierName.trim() || provider.name
        provider.baseUrl = (baseUrl || '').trim()
        provider.headersJson = (headersJson || '').trim()
        return provider
      }

      async function finish(provider) {
        const payload = clone(provider)
        delete payload.hasApiKey
        if (apiKey !== undefined) payload.apiKey = apiKey
        const result = await api('provider/save', { method: 'POST', body: payload })
        await onSaved(result)
      }

      async function fetchModels() {
        if ((baseUrl || '').trim() === '') {
          setError(L('先填供应商的基础地址', 'Fill the supplier base URL first'))
          return
        }
        setFetching(true)
        setError('')
        setFetchInfo('')
        try {
          const result = await api('supplier/models', {
            method: 'POST',
            body: {
              providerId: currentProvider ? currentProvider.id : undefined,
              baseUrl: (baseUrl || '').trim(),
              apiKey: apiKey === undefined ? undefined : apiKey,
              headersJson: headersJson || '',
              kind: isNewSupplier ? kind : providerKind,
            },
          })
          if (!result || result.ok !== true) {
            setFetched([])
            setError((result && result.error) || L('没能从上游取到模型列表', 'Could not read the model list'))
            return
          }
          setFetched((result.models || []).map((row) => ({ id: row.id, selected: false, mediaType: 'image' })))
          setFetchInfo(result.source ? L(`来源：${result.source}`, `Source: ${result.source}`) : '')
        } catch (fetchError) {
          setError(fetchError && fetchError.message ? fetchError.message : String(fetchError))
        } finally {
          setFetching(false)
        }
      }

      function patchRow(id, patch) {
        setFetched((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)))
      }

      function toggleAll(selected) {
        setFetched((rows) => rows.map((row) => ({ ...row, selected })))
      }

      async function addSelected() {
        const chosen = fetched.filter((row) => row.selected)
        if (chosen.length === 0) {
          setError(L('先勾选要添加的模型', 'Select at least one model first'))
          return
        }
        if ((baseUrl || '').trim() === '') {
          setError(L('填供应商的基础地址', 'The supplier needs a base URL'))
          return
        }
        setBusy(true)
        setError('')
        try {
          const provider = buildProvider()
          const models = clone(provider.models || [])
          let added = 0
          for (const row of chosen) {
            const exists = models.some((model) => model.name === row.id
              || (model.openai && model.openai.model === row.id))
            if (exists) continue
            models.push({
              id: newId('m'),
              name: row.id,
              mediaType: row.mediaType,
              enabled: true,
              note: '',
              comfy: null,
              openai: provider.kind === 'openai'
                ? (row.mediaType === 'video'
                  ? { model: row.id, size: '720P', editModel: '', responseFormat: 'b64_json', videoMode: 'text', aspectRatio: '16:9' }
                  : { model: row.id, size: '1024x1024', editModel: '', responseFormat: 'b64_json' })
                : null,
              http: provider.kind === 'http'
                ? { t2i: emptyHttpOp(), edit: null, timeoutMs: 300000 }
                : null,
            })
            added += 1
          }
          if (added === 0) {
            setError(L('勾选的模型都已经在列表里了', 'Those models are already in the list'))
            return
          }
          provider.models = models
          await finish(provider)
        } catch (saveError) {
          setError(saveError && saveError.message ? saveError.message : String(saveError))
        } finally {
          setBusy(false)
        }
      }

      async function submit() {
        if (modelName.trim() === '') {
          setError(L('先给模型起个名字', 'Give the model a name first'))
          return
        }
        if ((baseUrl || '').trim() === '') {
          setError(L('填供应商的基础地址', 'The supplier needs a base URL'))
          return
        }
        setBusy(true)
        setError('')
        try {
          const provider = buildProvider()
          const models = clone(provider.models || [])
          const model = editingModel && currentProvider && currentProvider.id === editingProvider.id
            ? clone(editingModel)
            : {
              id: newId('m'),
              name: '',
              mediaType: 'image',
              enabled: true,
              note: '',
              comfy: null,
              openai: null,
              http: null,
            }
          model.name = modelName.trim()
          model.mediaType = mediaType
          if (provider.kind === 'openai') {
            model.openai = {
              model: (openai.model || '').trim(),
              size: (openai.size || '').trim(),
              editModel: (openai.editModel || '').trim(),
              responseFormat: openai.responseFormat || 'b64_json',
              videoMode: (openai.videoMode || '').trim(),
              aspectRatio: (openai.aspectRatio || '').trim(),
            }
            model.http = null
          } else {
            model.http = { t2i: httpOps.t2i, edit: httpOps.edit, timeoutMs: httpOps.timeoutMs || 300000 }
            model.openai = null
          }
          const index = models.findIndex((item) => item.id === model.id)
          if (index >= 0) models[index] = model
          else models.push(model)
          provider.models = models
          await finish(provider)
        } catch (saveError) {
          setError(saveError && saveError.message ? saveError.message : String(saveError))
        } finally {
          setBusy(false)
        }
      }

      const footer = h(React.Fragment, null,
        h(Button, { onClick: onClose, children: L('取消', 'Cancel') }),
        mode === 'fetch'
          ? h(Button, {
            variant: 'primary',
            onClick: addSelected,
            disabled: busy || selectedCount === 0,
            children: busy
              ? L('保存中…', 'Saving…')
              : L(`添加选中的 ${selectedCount} 个模型`, `Add ${selectedCount} model(s)`),
          })
          : h(Button, {
            variant: 'primary',
            onClick: submit,
            disabled: busy,
            children: busy ? L('保存中…', 'Saving…') : L('保存', 'Save'),
          }))

      return h(Modal, {
        title: editingModel ? L('编辑供应商模型', 'Edit supplier model') : L('添加供应商模型', 'Add supplier model'),
        onClose,
        footer,
      },
      h(Field, { label: L('供应商', 'Supplier') },
        h(Select, {
          value: supplierId,
          disabled: Boolean(editingProvider),
          onChange: (event) => pickSupplier(event.target.value),
        },
        editingProvider ? null : h('option', { value: '' }, L('新建供应商', 'New supplier')),
        suppliers.map((provider) => h('option', { key: provider.id, value: provider.id }, provider.name || L('未命名供应商', 'Untitled supplier'))))),

      isNewSupplier
        ? h('div', { className: 'apk-row' },
          h(Field, { label: L('供应商名称', 'Supplier name') },
            h(TextInput, {
              value: supplierName,
              placeholder: L('例如 OpenAI、某家视频 API', 'e.g. OpenAI or a video API'),
              onChange: (event) => setSupplierName(event.target.value),
            })),
          h(Field, { label: L('接口类型', 'API kind') },
            h(Segmented, {
              value: kind,
              options: [
                { value: 'openai', label: L('OpenAI 兼容', 'OpenAI-compatible') },
                { value: 'http', label: L('自定义 HTTP', 'Custom HTTP') },
              ],
              onChange: (next) => {
                setKind(next)
              },
              ariaLabel: L('接口类型', 'API kind'),
            })))
        : h('p', { className: 'apk-hint' }, providerKind === 'openai'
          ? L('OpenAI 兼容：/v1/images/generations 与 /v1/images/edits', 'OpenAI-compatible: /v1/images/generations and /v1/images/edits')
          : L('自定义 HTTP：自己写请求体模板与结果路径', 'Custom HTTP: your own request template and result path')),

      h('div', { className: 'apk-row' },
        h(Field, {
          label: L('基础地址', 'Base URL'),
          hint: providerKind === 'openai' ? L('例如 https://api.openai.com（自动补 /v1）', 'e.g. https://api.openai.com (adds /v1)') : undefined,
        },
        h(TextInput, {
          value: baseUrl,
          placeholder: providerKind === 'openai' ? 'https://api.openai.com' : 'https://example.com/api',
          onChange: (event) => setBaseUrl(event.target.value),
        })),
        h(Field, {
          label: 'API Key',
          hint: hasSavedKey ? L('已保存；留空保持不变', 'Saved; leave blank to keep it') : L('没有就留空', 'Leave blank when none is needed'),
        },
        h(TextInput, {
          type: 'password',
          value: apiKey === undefined ? '' : apiKey,
          placeholder: hasSavedKey ? '••••••••' : '',
          onChange: (event) => setApiKey(event.target.value),
        }))),

      providerKind === 'http'
        ? h(Field, { label: L('自定义请求头（JSON）', 'Custom headers (JSON)') },
          h(TextArea, {
            rows: 2,
            value: headersJson,
            placeholder: '{"x-api-key": "..."}',
            onChange: (event) => setHeadersJson(event.target.value),
          }))
        : null,

      h('div', { className: 'apk-divider' }),

      mode === 'fetch'
        ? h(React.Fragment, null,
          h('div', { className: 'apk-head' },
            h('h2', { className: 'apk-h2 apk-grow' }, L('模型', 'Models')),
            h(Button, {
              onClick: fetchModels,
              disabled: fetching,
              children: fetching ? L('获取中…', 'Fetching…') : L('从上游获取模型', 'Fetch models'),
            }),
            fetched.length > 0
              ? h(Button, {
                onClick: () => toggleAll(selectedCount !== fetched.length),
                children: selectedCount === fetched.length ? L('清空', 'Clear') : L('全选', 'Select all'),
              })
              : null,
            h(Button, { onClick: () => { setMode('manual'); setError('') }, children: L('手动填写', 'Enter manually') })),
          h('p', { className: 'apk-hint' }, L(
            '用上面的基础地址和 API Key 读取供应商的模型列表，勾选后一次加入；每个模型可以选择图片或视频。',
            'Reads the supplier’s model list with the base URL and key above; tick models to add at once and choose image or video for each.',
          )),
          fetchInfo === '' ? null : h('p', { className: 'apk-hint apk-mono' }, fetchInfo),
          fetched.length === 0
            ? h('p', { className: 'apk-hint' }, L('还没有获取模型：点「从上游获取模型」。', 'No models yet: use “Fetch models”.'))
            : fetched.map((row) => h('div', { className: 'apk-item', key: row.id },
              h('label', { className: 'apk-toggle apk-grow' },
                h('input', {
                  type: 'checkbox',
                  checked: row.selected,
                  onChange: (event) => patchRow(row.id, { selected: event.target.checked }),
                }),
                h('span', { className: 'apk-mono' }, row.id)),
              h(Segmented, {
                value: row.mediaType,
                options: [
                  { value: 'image', label: L('图片', 'Image') },
                  { value: 'video', label: L('视频', 'Video') },
                ],
                onChange: (next) => patchRow(row.id, { mediaType: next }),
                ariaLabel: L('产出类型', 'Output type'),
              }))))
        : h(React.Fragment, null,
          editingModel
            ? null
            : h('div', { className: 'apk-head' },
              h('span', { className: 'apk-hint apk-grow' }, L('手动填写一个模型', 'Enter one model by hand')),
              h(Button, { onClick: () => { setMode('fetch'); setError('') }, children: L('从上游获取', 'Fetch from upstream') })),
          h('div', { className: 'apk-row' },
            h(Field, { label: L('模型名称', 'Model name') },
              h(TextInput, {
                value: modelName,
                placeholder: L('例如 gpt-image-1、某家模型名', 'e.g. gpt-image-1'),
                onChange: (event) => setModelName(event.target.value),
              })),
            h(Field, { label: L('产出类型', 'Output type') },
              h(Segmented, {
                value: mediaType,
                options: [
                  { value: 'image', label: L('图片', 'Image') },
                  { value: 'video', label: L('视频', 'Video') },
                ],
                onChange: setMediaType,
                ariaLabel: L('产出类型', 'Output type'),
              }))),
          providerKind === 'openai'
            ? (mediaType === 'video'
              ? h('div', { className: 'apk-col' },
                h('div', { className: 'apk-row' },
                  h(Field, { label: L('模型 id', 'Model id') },
                    h(TextInput, { value: openai.model, placeholder: 'your-video-model', onChange: (event) => setOpenai({ ...openai, model: event.target.value }) })),
                  h(Field, { label: L('视频模式', 'Video mode'), hint: L('text=文生视频；reference=参考图；keyframe=首尾帧（给了参考图会自动改 reference）', 'text / reference / keyframe; a reference image switches text to reference') },
                    h(TextInput, { value: openai.videoMode || '', placeholder: 'text', onChange: (event) => setOpenai({ ...openai, videoMode: event.target.value }) })),
                  h(Field, { label: L('尺寸', 'Size'), hint: L('Agnes 用 720P / 1080P / 1K / 2K；填错会按 720P 处理', 'Agnes uses 720P / 1080P / 1K / 2K; anything else falls back to 720P') },
                    h(TextInput, { value: openai.size, placeholder: '720P', onChange: (event) => setOpenai({ ...openai, size: event.target.value }) })),
                  h(Field, { label: L('画幅', 'Aspect ratio') },
                    h(TextInput, { value: openai.aspectRatio || '', placeholder: '16:9', onChange: (event) => setOpenai({ ...openai, aspectRatio: event.target.value }) }))),
                h('p', { className: 'apk-hint' }, L(
                  '创建 POST /v1/videos：不带素材 = 文生视频；带图自动进 reference（参考图）模式，1–2 张图也可用 keyframe 做首帧/尾帧；agnes-video-2.5 还支持参考视频/音频（videos / audios，Flash 不支持）。查询先试 /v1/videos/{id}，再退到 /agnesapi?video_id=…&model_name=…。',
                  'Creates with POST /v1/videos: no media = text-to-video; images switch to reference mode (1–2 images can also be keyframe first/last frames); agnes-video-2.5 additionally accepts reference video/audio (videos / audios, not on Flash). Polls /v1/videos/{id} then falls back to /agnesapi?video_id=…&model_name=…',
                )))
              : h('div', { className: 'apk-col' },
                h('div', { className: 'apk-row' },
                  h(Field, { label: L('模型 id', 'Model id') },
                    h(TextInput, { value: openai.model, placeholder: 'your-image-model', onChange: (event) => setOpenai({ ...openai, model: event.target.value }) })),
                  h(Field, { label: L('尺寸', 'Size'), hint: L('如 1024x1024 或 1K / 2K', 'e.g. 1024x1024 or 1K / 2K') },
                    h(TextInput, { value: openai.size, placeholder: '1024x1024', onChange: (event) => setOpenai({ ...openai, size: event.target.value }) }))),
                h('p', { className: 'apk-hint' }, L(
                  '图片模型不区分文生图和图像编辑：文生图直接发 prompt，带参考图时把图片放进同一个接口（火山/豆包用 image 字段；OpenAI 自动改用 /images/edits）。',
                  'Image models are not split into text-to-image and edit: a prompt goes to the endpoint directly, and a reference image is sent to the same call (Volcano/Doubao use an image field; OpenAI falls back to /images/edits).',
                ))))
            : h('div', { className: 'apk-col' },
              h(HttpOpFields, {
                title: L('图片接口', 'Image endpoint'),
                op: httpOps.t2i,
                onChange: (next) => setHttpOps({ ...httpOps, t2i: next }),
              }),
              h('p', { className: 'apk-hint' }, L(
                '同一个接口同时用于文生图和参考图改图：模板里放 {{image}}（或 {{image_1}} 到 {{image_4}}），有参考图时会被替换成 data URL。',
                'One endpoint serves both: put {{image}} (or {{image_1}}…{{image_4}}) in the template and it is replaced with a data URL when references are supplied.',
              )))),

      error === '' ? null : h(Notice, { tone: 'error' }, error),
      )
    }

    function HttpOpFields({ title, op, onChange, onRemove }) {
      useLocaleTick()
      if (!op) {
        return h('div', { className: 'apk-subcard' },
          h('div', { className: 'apk-head' },
            h('span', { className: 'apk-h2 apk-grow' }, title),
            h(Button, { onClick: () => onChange(emptyHttpOp()), children: L('配置这个接口', 'Configure') })))
      }
      const update = (next) => onChange({ ...op, ...next })
      return h('div', { className: 'apk-subcard' },
        h('div', { className: 'apk-head' },
          h('span', { className: 'apk-h2 apk-grow' }, title),
          onRemove === undefined ? null : h(Button, { variant: 'danger', onClick: onRemove, children: L('移除', 'Remove') })),
        h('div', { className: 'apk-row' },
          h(Field, { label: L('请求地址', 'Request URL') },
            h(TextInput, {
              value: op.url,
              placeholder: 'https://example.com/v1/generate',
              onChange: (event) => update({ url: event.target.value }),
            })),
          h(Field, { label: L('方法', 'Method') },
            h(Select, { value: op.method, onChange: (event) => update({ method: event.target.value }) },
              h('option', { value: 'POST' }, 'POST'),
              h('option', { value: 'GET' }, 'GET')))),
        h(Field, {
          label: L('请求体模板', 'Request body template'),
          hint: '{{prompt}} {{negative_prompt}} {{model}} {{size}} {{image}} {{image_1}}…',
        },
        h(TextArea, {
          rows: 4,
          value: op.bodyTemplate,
          onChange: (event) => update({ bodyTemplate: event.target.value }),
        })),
        h(Field, {
          label: L('结果路径', 'Result path'),
          hint: L('从响应 JSON 取媒体地址或 base64，例如 data.0.url', 'Media URL or base64 inside the response, e.g. data.0.url'),
        },
        h(TextInput, { value: op.resultPath, onChange: (event) => update({ resultPath: event.target.value }) })),
        h(Toggle, {
          checked: op.asyncMode,
          onChange: (value) => update({ asyncMode: value }),
          label: L('异步：先提交拿任务 id，再轮询结果', 'Async: submit for a task id, then poll'),
        }),
        op.asyncMode
          ? h('div', { className: 'apk-col' },
            h('div', { className: 'apk-row' },
              h(Field, { label: L('任务 id 路径', 'Task id path') },
                h(TextInput, { value: op.taskIdPath, onChange: (event) => update({ taskIdPath: event.target.value }) })),
              h(Field, { label: L('轮询地址模板', 'Poll URL template') },
                h(TextInput, {
                  value: op.pollUrlTemplate,
                  placeholder: 'https://example.com/tasks/{{task_id}}',
                  onChange: (event) => update({ pollUrlTemplate: event.target.value }),
                }))),
            h('div', { className: 'apk-row' },
              h(Field, { label: L('状态路径', 'Status path') },
                h(TextInput, { value: op.statusPath, onChange: (event) => update({ statusPath: event.target.value }) })),
              h(Field, { label: L('完成状态值', 'Done values') },
                h(TextInput, { value: op.doneValues, onChange: (event) => update({ doneValues: event.target.value }) })),
              h(Field, { label: L('轮询结果路径', 'Poll result path') },
                h(TextInput, {
                  value: op.pollResultPath,
                  placeholder: 'result.url',
                  onChange: (event) => update({ pollResultPath: event.target.value }),
                }))),
          )
          : null)
    }

    /* ------------------------------------------------------------------ */
    /* Composer model picker                                              */
    /* ------------------------------------------------------------------ */

    function ModelPicker(props) {
      useLocaleTick()
      const sessionId = props.sessionId ? String(props.sessionId) : ''
      const [state, setState] = useState(null)
      const [loaded, setLoaded] = useState(false)
      const [open, setOpen] = useState(false)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const buttonRef = useRef(null)
      const popRef = useRef(null)
      const supportsPopover = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype

      async function reload() {
        try {
          const next = await api(`state?sessionId=${encodeURIComponent(sessionId)}`)
          setState(next)
          setError('')
        } catch (loadError) {
          setError(loadError && loadError.message ? loadError.message : L('读取模型失败', 'Cannot load models'))
        } finally {
          setLoaded(true)
        }
      }

      useEffect(() => {
        void reload()
      }, [sessionId])
      usePluginChanged(reload)

      useEffect(() => {
        if (!open) return undefined
        const pop = popRef.current
        const button = buttonRef.current
        if (!pop || !button) return undefined
        // Opens upward from the composer button; the popover API keeps it in
        // the top layer so no composer overflow can clip it.
        const place = () => {
          const rect = button.getBoundingClientRect()
          pop.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 8 - (pop.offsetWidth || 320)))}px`
          pop.style.bottom = `${Math.max(8, window.innerHeight - rect.top + 8)}px`
          pop.style.top = 'auto'
          pop.style.right = 'auto'
        }
        if (supportsPopover) {
          try {
            pop.showPopover()
          } catch {
            // already open
          }
        }
        place()
        const onPointer = (event) => {
          if (pop.contains(event.target) || button.contains(event.target)) return
          setOpen(false)
        }
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
        }
        document.addEventListener('pointerdown', onPointer, true)
        document.addEventListener('keydown', onKey, true)
        window.addEventListener('resize', place)
        return () => {
          document.removeEventListener('pointerdown', onPointer, true)
          document.removeEventListener('keydown', onKey, true)
          window.removeEventListener('resize', place)
          if (supportsPopover && pop.matches(':popover-open')) {
            try {
              pop.hidePopover()
            } catch {
              // already closed
            }
          }
        }
      }, [open])

      const models = state?.models || []
      const enabledModels = models.filter((model) => model.enabled)
      const imageModels = enabledModels.filter((model) => model.mediaType !== 'video')
      const videoModels = enabledModels.filter((model) => model.mediaType === 'video')
      const imagePickId = state?.imageModelId || ''
      const videoPickId = state?.videoModelId || ''
      const imagePick = imageModels.find((model) => model.id === imagePickId)
      const videoPick = videoModels.find((model) => model.id === videoPickId)

      async function choose(kind, modelId) {
        setBusy(kind)
        setError('')
        try {
          const body = { sessionId }
          body[kind === 'video' ? 'videoModelId' : 'imageModelId'] = modelId
          const next = await api('selection', { method: 'POST', body })
          if (next && next.state) setState(next.state)
          notifyChanged()
        } catch (selectError) {
          setError(selectError && selectError.message ? selectError.message : L('切换模型失败', 'Cannot switch model'))
          await reload()
        } finally {
          setBusy('')
        }
      }

      if (!loaded) return null

      const title = imagePick || videoPick
        ? L(`图片：${imagePick ? imagePick.name : '未选'}；视频：${videoPick ? videoPick.name : '未选'}`,
          `Image: ${imagePick ? imagePick.name : 'none'}; video: ${videoPick ? videoPick.name : 'none'}`)
        : L('选择图片/视频模型', 'Choose image/video models')

      const rows = (kind, list, pickId) => (list.length === 0
        ? h('div', { className: 'apk-pickempty' }, L('没有可用模型', 'No models'))
        : list.map((model) => h('button', {
          key: model.id,
          type: 'button',
          className: 'apk-pickrow',
          'data-selected': model.id === pickId ? '1' : undefined,
          disabled: busy !== '',
          onClick: () => { void choose(kind, model.id) },
        },
        h('span', { className: 'apk-pickrow-main' },
          h('span', { className: 'apk-pickrow-name', title: model.name }, model.name),
          h('span', { className: 'apk-chip' }, model.mediaType === 'video' ? L('视频', 'Video') : L('图片', 'Image'))),
        h('span', { className: 'apk-pickrow-prov' }, model.providerName),
        model.id === pickId ? h('span', { className: 'apk-pickcheck' }, '✓') : null)))

      return h(React.Fragment, null,
        h('style', { key: 'style' }, CSS),
        h('button', {
          key: 'button',
          ref: buttonRef,
          type: 'button',
          className: 'apk-tool',
          'aria-expanded': open ? 'true' : 'false',
          'aria-haspopup': 'true',
          title,
          disabled: sessionId === '',
          onClick: () => setOpen((value) => !value),
        },
        h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
          h('rect', { x: 2.6, y: 4.6, width: 13.2, height: 11.2, rx: 2.4, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8 }),
          h('circle', { cx: 6.6, cy: 8.4, r: 1.2, fill: 'currentColor' }),
          h('path', { d: 'M3.4 14.2l3.4-3.1 2.5 2.2 3-2.7 2.6 2.4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
          h('path', { d: 'M18.4 9.2v5.8l5-2.9z', fill: 'currentColor' }))),
        h('span', {
          key: 'status',
          className: 'apk-toolstate',
          'aria-hidden': true,
        }, [
          imagePick ? h('i', { key: 'i', className: 'apk-dot apk-dot-image', title: imagePick.name }) : null,
          videoPick ? h('i', { key: 'v', className: 'apk-dot apk-dot-video', title: videoPick.name }) : null,
        ]),
        open
          ? h('div', {
            key: 'pop',
            ref: popRef,
            className: 'apk-pop',
            popover: supportsPopover ? 'manual' : undefined,
            style: supportsPopover ? undefined : { display: 'flex' },
          },
          h('div', { className: 'apk-pop-cols' },
            h('div', { className: 'apk-pop-col' },
              h('div', { className: 'apk-pop-title' }, L('图片模型', 'Image models')),
              rows('image', imageModels, imagePickId)),
            h('div', { className: 'apk-pop-divider', 'aria-hidden': true }),
            h('div', { className: 'apk-pop-col' },
              h('div', { className: 'apk-pop-title' }, L('视频模型', 'Video models')),
              rows('video', videoModels, videoPickId))))
          : null,
        error === ''
          ? null
          : h('span', { className: 'apk-chip apk-chip-bad', title: error }, '!'),
      )
    }

    function SectionIcon({ size = 18, active = false }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 48 48',
        'aria-hidden': true,
        style: { display: 'block', opacity: active ? 1 : 0.9 },
      },
      h('rect', { x: 10, y: 12, width: 18, height: 15, rx: 3, fill: 'none', stroke: 'currentColor', strokeWidth: 2.6 }),
      h('circle', { cx: 15.6, cy: 17.4, r: 1.8, fill: 'currentColor' }),
      h('path', {
        d: 'M11.6 24.2l4.4-4.1 3.3 3 4-3.6 3.1 2.9',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }),
      h('path', { d: 'M31.4 20.6v8.4l7-4.2z', fill: 'currentColor' }),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Plugin wiring                                                      */
    /* ------------------------------------------------------------------ */

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        clientCtx = ctx
        readLocale(ctx)
        if (typeof ctx.locale?.subscribe === 'function') {
          const dispose = ctx.locale.subscribe(() => readLocale(ctx))
          if (typeof ctx.effect === 'function') ctx.effect(() => dispose)
        }

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: NS,
          order: 55,
          label: () => L('API 接入', 'API plug'),
        }, SettingsPage))

        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: NS,
        }, SectionIcon))

        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'api-plug-model',
          order: 40,
        }, ModelPicker))
      },
    }
  },
})
