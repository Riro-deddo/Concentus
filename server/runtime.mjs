import { join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createCatalog } from './catalog.mjs'
import { createConnections } from './connections.mjs'
import { createClientSetup } from './client-setup.mjs'
import { createQwenLogin } from './qwen-login.mjs'
import { createBrowserLogin } from './browser-login.mjs'
import { createApp } from './http.mjs'
import { createIconCache } from './icon-cache.mjs'
import { createNetworkActivity } from './network-activity.mjs'

// The browser launcher keeps its existing cache locations. An installed
// desktop app keeps writable files in the current user's data directory.
export function createRuntime({
  dataDir,
  desktopSecret,
  webKit,
  updates,
  activity = createNetworkActivity(),
} = {}) {
  const cacheFile = (name) => (dataDir ? join(dataDir, name) : undefined)
  const profile = dataDir ?? join(homedir(), '.concentus')
  const iconCache = createIconCache({ file: cacheFile('publisher-icons-v1.json'), activity })
  const library = createCatalog({
    file: cacheFile('catalog-v1.json'),
    policyFile: dataDir ? undefined : join(profile, 'browser-network-v1.json'),
    activity,
    iconCache,
    routerFetch: (url, init, manual) => clients.fetchDirectory(url, init, manual),
    localIcons: () => clients.localIcons(),
    key: process.env.CONCENTUS_AA_KEY,
    offline: process.env.CONCENTUS_OFFLINE === '1',
  })
  // Do not pass an optional data-service key to CLI subprocesses.
  delete process.env.CONCENTUS_AA_KEY
  let ready = false
  const clients = createConnections({
    activity,
    cancelIconSync: iconCache.cancel,
    networkDir: join(profile, 'api-network'),
    offline: process.env.CONCENTUS_OFFLINE === '1',
    browserLogin: process.env.CONCENTUS_OFFLINE === '1' ? undefined : createBrowserLogin(),
    // Offline discovery must still respect the locally selected billing route.
    qwenLogin: createQwenLogin({
      offline: process.env.CONCENTUS_OFFLINE === '1',
      choiceFile:
        cacheFile('qwen-subscription') ??
        fileURLToPath(new URL('../.concentus/qwen-subscription', import.meta.url)),
    }),
    routerModels: library.routerModels,
    quote: library.quote,
    retiredRouterModels: library.retiredRouterModels,
    discoverAccounts: () => ready && library.discoverAccounts(),
  })
  const setup = createClientSetup({
    offline: process.env.CONCENTUS_OFFLINE === '1',
    changed: clients.clientChanged,
    signingIn: clients.loginPending,
  })
  const app = createApp(clients, library, {
    desktopSecret,
    webKit,
    updates,
    dataDir: profile,
    setup,
  })
  return {
    app,
    async start() {
      await library.start(clients.refreshModels, () => {
        ready = true
      })
    },
    close() {
      app.emit('shutdown')
      app.close()
      app.closeAllConnections()
    },
  }
}
