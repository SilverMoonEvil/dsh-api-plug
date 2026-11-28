/**
 * Host half of the API-plug bundle.
 *
 * Owns three things and nothing else:
 *  - the provider/model store under the profile's `plugin-data` directory,
 *  - the `/api-plug` HTTP surface the Settings page and composer picker call,
 *  - the `media_list_models` / `media_generate` tools the agent calls.
 *
 * Rendering lives in `./client.js`; the bundle patch mounts this module once.
 */
import { Generator } from './lib/generate.js'
import { createRoutes } from './lib/routes.js'
import { Store, pluginDataDir } from './lib/store.js'
import { defaultWorkspace, registerMediaTools } from './lib/tools.js'

export const name = 'dsh-api-plug'

function resolveLogger(ctx) {
  const raw = typeof ctx.logger === 'function' ? ctx.logger('dsh-api-plug') : ctx.logger
  if (raw && typeof raw.warn === 'function') return raw
  return {
    warn: (...args) => console.warn(...args),
    info: (...args) => console.info(...args),
  }
}

export function apply(ctx, config = {}) {
  const logger = resolveLogger(ctx)
  const store = new Store({ dir: pluginDataDir(config?.dataDir), logger })
  const resolveWorkspace = (context) => defaultWorkspace(ctx, context)
  const generator = new Generator({ store, logger, resolveWorkspace })

  void store.load().catch((error) => {
    logger.warn(`[dsh-api-plug] cannot load provider state: ${error && error.message ? error.message : error}`)
  })

  ctx.inject(['webServer'], (scoped) => {
    const handler = createRoutes({ store, generator, logger, resolveWorkspace })
    scoped.effect(() => scoped.webServer.register({
      kind: 'prefix',
      path: '/api-plug',
      handler,
    }))
  })

  ctx.inject(['tools'], (scoped) => {
    scoped.effect(() => registerMediaTools(scoped, { store, generator }))
  })
}
