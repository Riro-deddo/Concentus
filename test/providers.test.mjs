import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { discover, invoke, openLogin } from '../server/providers.mjs'

// Exercise real stdio, cancellation and process exit without invoking an account.
async function fakeClients(t, program, terminal) {
  const bin = await mkdtemp(join(tmpdir(), 'concentus-fixture-'))
  const initial = process.env.PATH
  t.after(async () => {
    process.env.PATH = initial
    await rm(bin, { recursive: true, force: true })
  })
  process.env.PATH = bin
  const windows = process.platform === 'win32'
  for (const id of ['codex', 'agy', 'gemini', 'claude']) {
    const ext = windows ? (id === 'gemini' ? '.cmd' : '.exe') : ''
    await writeFile(join(bin, id + ext), '', { mode: 0o700 })
  }
  const entry = join(bin, 'node_modules', '@google', 'gemini-cli', 'dist', 'index.js')
  await mkdir(dirname(entry), { recursive: true })
  await writeFile(entry, '')
  const spawn = childProcess.spawn
  const calls = []
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    if (terminal) return terminal(file, args, options)
    const npm = file === process.execPath
    if (npm) assert.equal(args.shift(), entry)
    else assert.equal(dirname(file), bin)
    const id = npm ? 'gemini' : basename(file, '.exe')
    const child = spawn(process.execPath, ['-e', program, '--', id, ...args], options)
    calls.push({ id, args, options, child })
    return child
  })
  return calls
}

test('login only opens an interactive Windows console with fixed official arguments', async (t) => {
  const launches = []
  await fakeClients(t, '', (file, args, options) => {
    const processMock = new EventEmitter()
    processMock.unref = () => processMock.emit('close')
    launches.push({ file, args, options })
    queueMicrotask(() => processMock.emit('spawn'))
    return processMock
  })
  for (const bad of ['ollama', 'codex login', '__proto__', 'agy && echo', ['codex']]) {
    await assert.rejects(openLogin(bad), /不支持/)
  }
  assert.equal(launches.length, 0)
  if (process.platform !== 'win32') {
    await assert.rejects(openLogin('codex'), /终端运行 codex login/)
    assert.equal(launches.length, 0)
    return
  }
  const bin = process.env.PATH
  const expected = {
    codex: [join(bin, 'codex.exe'), 'login'],
    agy: [join(bin, 'agy.exe'), 'login'],
    claude: [join(bin, 'claude.exe'), 'auth', 'login'],
    gemini: [process.execPath, join(bin, 'node_modules', '@google', 'gemini-cli', 'dist', 'index.js')],
  }
  for (const [id, args] of Object.entries(expected)) {
    await openLogin(id)
    const launch = launches.at(-1)
    assert.equal(basename(launch.file), 'conhost.exe')
    assert.deepEqual(launch.args, ['--', ...args])
    assert.equal(launch.options.shell, false)
    assert.equal(launch.options.detached, true)
    assert.equal(launch.options.stdio, 'ignore')
    assert.equal(launch.options.windowsHide, false)
    assert.notEqual(launch.options.cwd, process.cwd())
  }
})

test('discovery distinguishes installed, signed-in and signed-out clients without leaking details', async (t) => {
  const calls = await fakeClients(
    t,
    "console.log('private user'); process.exitCode = process.argv[1] === 'agy' ? 1 : 0",
  )
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      models: [
        { name: 'qwen:8b' },
        { name: 'gemma:cloud' },
        { name: 'a:123-cloud' },
        { name: 'alias', remote_host: 'remote' },
        { name: 'alias2', remote_model: 'large' },
      ],
    }),
  )
  const services = await discover()
  const status = Object.fromEntries(services.map((s) => [s.id, s.status]))
  assert.deepEqual(status, {
    codex: 'ready',
    agy: 'login',
    gemini: 'installed',
    claude: 'ready',
    ollama: 'ready',
  })
  assert.deepEqual(services.find((s) => s.id === 'ollama').models, ['qwen:8b'])
  assert.doesNotMatch(JSON.stringify(services), /private user/)
  assert.equal(calls.length, 3)
  assert.deepEqual(calls.find((c) => c.id === 'agy').args, ['login', '--status'])
})

test('all CLI adapters pass input privately and enforce their tool restrictions', async (t) => {
  const prompt = '/help & echo "中文" \n第二行 | $USER'
  const calls = await fakeClients(
    t,
    String.raw`
    const id = process.argv[1];
    const input = require('node:fs').readFileSync(0, 'utf8');
    if (id === 'agy') {
      console.log(JSON.stringify({ event: 'init' }));
      console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: JSON.parse(input).message.content } }));
    } else if (id === 'gemini') {
      const rule = require('node:fs').readFileSync('deny.toml', 'utf8');
      if (!rule.includes('toolName = "*"') || !rule.includes('decision = "deny"')) process.exit(1);
      console.log(JSON.stringify({ response: input.slice(input.indexOf('\n') + 1), stats: { private: 1 } }));
    } else process.stdout.write(input);
  `,
  )
  for (const provider of ['codex', 'agy', 'gemini', 'claude']) {
    const model = provider === 'codex' ? '' : 'example-v1'
    assert.equal(await invoke({ provider, prompt, model }), prompt)
    const { args, options } = calls.at(-1)
    assert.equal(options.shell, false)
    assert.equal(args.includes('--model'), Boolean(model))
    assert.ok(!args.join('').includes('第二行'))
    await assert.rejects(access(options.cwd), { code: 'ENOENT' })
    if (provider === 'codex') {
      assert.ok(args.includes('read-only') && args.includes('shell_tool'))
      assert.equal(args.at(-1), '-')
    }
    if (provider === 'agy')
      assert.equal(JSON.parse(args[args.indexOf('--settings') + 1]).toolPermission, 'strict')
    if (provider === 'claude') assert.equal(args[args.indexOf('--tools') + 1], '')
  }
  assert.equal(new Set(calls.map((c) => c.options.cwd)).size, 4)
})

test('refuses unknown programs and unsafe model arguments before spawning', async (t) => {
  const calls = await fakeClients(t, 'process.exit(1)')
  for (const provider of ['constructor', '../codex', 'toString', ['codex']]) {
    await assert.rejects(invoke({ provider, prompt: 'x' }), /不支持/)
  }
  for (const model of ['--dangerously-skip-permissions', 'a ;ls', '-m', {}, 'a\nb']) {
    await assert.rejects(invoke({ provider: 'agy', model, prompt: 'x' }), /名称无效/)
  }
  assert.equal(calls.length, 0)
})

test('Gemini receives literal file mentions without triggering client-side expansion', async (t) => {
  await fakeClients(
    t,
    String.raw`
    const input = require('node:fs').readFileSync(0, 'utf8');
    if (input.includes('@') || input.startsWith('/')) process.exit(1);
    console.log(JSON.stringify({ response: JSON.parse(input.slice(input.indexOf('\n') + 1)) }));
  `,
  )
  const prompt = '/help\n@example.txt\nuser@example.org'
  assert.equal(await invoke({ provider: 'gemini', prompt }), prompt)
})

test('non-zero CLI errors discard stderr and partial output, stdout has a hard bound', async (t) => {
  await fakeClients(
    t,
    "if(process.argv[1] === 'codex') { console.error('secret'); console.log('private'); process.exitCode=1 } else process.stdout.write('x'.repeat(1048577))",
  )
  await assert.rejects(
    invoke({ provider: 'codex', prompt: 'x' }),
    (err) => /运行失败/.test(err.message) && !/secret|private/.test(err.message),
  )
  await assert.rejects(invoke({ provider: 'claude', prompt: 'x' }), /1 MiB/)
})

test('abort terminates the active process and cleans its working directory', async (t) => {
  const calls = await fakeClients(t, 'setTimeout(() => {}, 9000)')
  const signal = AbortSignal.timeout(300)
  await assert.rejects(invoke({ provider: 'claude', prompt: 'x', signal }), { name: 'TimeoutError' })
  const [{ child, options }] = calls
  assert.ok(child.exitCode !== null || child.signalCode !== null)
  await assert.rejects(access(options.cwd), { code: 'ENOENT' })
})

test('Ollama accepts only discovered local models, disables redirects and returns answer text', async (t) => {
  let posts = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error')
    if (url === 'http://127.0.0.1:11434/api/tags') return Response.json({ models: [{ name: 'demo:8b' }] })
    assert.equal(url, 'http://127.0.0.1:11434/api/chat')
    assert.deepEqual(JSON.parse(options.body), {
      model: 'demo:8b',
      stream: false,
      messages: [{ role: 'user', content: '题目' }],
    })
    posts++
    return Response.json({ message: { content: '答案', thinking: 'private' } })
  })
  const ask = (model) => invoke({ provider: 'ollama', model, prompt: '题目' })
  await assert.rejects(ask(''), /本地模型/)
  await assert.rejects(ask('other'), /本地模型/)
  assert.equal(await ask('demo:8b'), '答案')
  assert.equal(posts, 1)
})
