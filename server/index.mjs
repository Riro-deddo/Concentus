import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from './http.mjs'
import { createCatalog } from './catalog.mjs'
import { createIconCache } from './icon-cache.mjs'
import { createConnections } from './connections.mjs'

if (!existsSync(new URL('../dist/index.html', import.meta.url))) {
  console.error('请在项目目录运行 npm ci 和 npm run build，再启动服务。')
  process.exit(1)
}

const port = Number(process.env.PORT ?? 43121)
const library = createCatalog({
  iconCache: createIconCache(),
  key: process.env.CONCENTUS_AA_KEY,
  offline: process.env.CONCENTUS_OFFLINE === '1',
})
// Do not pass an optional data-service key to CLI subprocesses.
delete process.env.CONCENTUS_AA_KEY
const clients = createConnections({
  routerModels: library.routerModels,
  discoverAccounts: library.discoverAccounts,
})
const app = createApp(clients, library)
app.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? '端口已被占用，请关闭旧服务或更换 PORT。' : err.message)
  process.exitCode = 1
})
app.listen(port, '127.0.0.1', async () => {
  await library.start(clients.refreshModels)
  const url = 'http://127.0.0.1:' + app.address().port
  console.log('Concentus  ' + url + '\n按 Ctrl+C 停止本地服务。')
  if (process.argv.includes('--open')) {
    const cmd =
      process.platform === 'win32'
        ? join(process.env.SystemRoot, 'explorer.exe')
        : process.platform === 'darwin'
          ? 'open'
          : 'xdg-open'
    const child = spawn(cmd, [url], { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => console.log('请在浏览器中打开 ' + url))
    child.unref()
  }
})
for (const name of ['SIGINT', 'SIGTERM'])
  process.once(name, () => {
    app.emit('shutdown')
    app.close()
    app.closeAllConnections()
  })
