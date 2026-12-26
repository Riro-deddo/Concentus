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

// The browser launcher keeps its existing cache locations. An installed
// desktop app keeps writable files in the current user's data directory.
export function createRuntime({ dataDir, desktopSecret, webKit, updates } = {}) {
  const cacheFile = (name) => (dataDir ? join(dataDir, name) : undefined)
  const iconCache = createIconCache({ file: cacheFile('publisher-icons-v1.json') })
  const library = createCatalog({
    file: cacheFile('catalog-v1.json'),
    iconCache,
    routerFetch: (url, init) => clients.fetchDirectory(url, init),
    localIcons: () => clients.localIcons(),
    key: process.env.CONCENTUS_AA_KEY,
    offline: process.env.CONCENTUS_OFFLINE === '1',
  })
  // Do not pass an optional data-service key to CLI subprocesses.
  delete process.env.CONCENTUS_AA_KEY
  const clients = createConnections({
    cancelIconSync: iconCache.cancel,
    networkDir: join(dataDir ?? join(homedir(), '.concentus'), 'api-network'),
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
    discoverAccounts: library.discoverAccounts,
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
    dataDir: dataDir ?? join(homedir(), '.concentus'),
    setup,
  })
  return {
    app,
    start: () => library.start(clients.refreshModels),
    close() {
      app.emit('shutdown')
      app.close()
      app.closeAllConnections()
    },
  }
}
