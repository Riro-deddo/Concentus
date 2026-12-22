import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveLanguage, translator } from '../shared/language.mjs'
import { createRuntime } from './runtime.mjs'

const t = translator(resolveLanguage(null, [Intl.DateTimeFormat().resolvedOptions().locale]))
if (!existsSync(new URL('../dist/index.html', import.meta.url))) {
  console.error(
    t(
      '请在项目目录运行 npm ci 和 npm run build，再启动服务。',
      'Run npm ci and npm run build in the project folder before starting the server.',
    ),
  )
  process.exit(1)
}

const port = Number(process.env.PORT ?? 43121)
const { app, start, close } = createRuntime()
app.on('error', (err) => {
  console.error(
    err.code === 'EADDRINUSE'
      ? t(
          '端口已被占用，请关闭旧服务或更换 PORT。',
          'Port already in use. Stop the previous service or change PORT.',
        )
      : err.message,
  )
  process.exitCode = 1
})
app.listen(port, '127.0.0.1', async () => {
  await start()
  const url = 'http://127.0.0.1:' + app.address().port
  console.log(
    'Concentus  ' + url + t('\n按 Ctrl+C 停止本地服务。', '\nPress Ctrl+C to stop the local service.'),
  )
  if (process.argv.includes('--open')) {
    const cmd =
      process.platform === 'win32'
        ? join(process.env.SystemRoot, 'explorer.exe')
        : process.platform === 'darwin'
          ? 'open'
          : 'xdg-open'
    const child = spawn(cmd, [url], { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => console.log(t('请在浏览器中打开 ', 'Open this address in your browser · ') + url))
    child.unref()
  }
})
for (const name of ['SIGINT', 'SIGTERM']) process.once(name, close)
