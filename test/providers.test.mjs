import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { discover, invoke, openLogin, probeClients } from '../server/providers.mjs'
import { createNetworkActivity } from '../server/network-activity.mjs'
import { loginTarget, spawnLogin, waitForLoginStart } from '../server/login-terminal.mjs'

// Exercise real stdio, cancellation and process exit without invoking an account.
async function fakeClients(t, program, terminal) {
  const bin = await mkdtemp(join(tmpdir(), 'concentus-fixture-'))
  const initial = process.env.PATH
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const home = process.env[homeKey]
  process.env[homeKey] = bin
  t.after(async () => {
    if (home === undefined) delete process.env[homeKey]
    else process.env[homeKey] = home
    process.env.PATH = initial
    await rm(bin, { recursive: true, force: true })
  })
  process.env.PATH = bin
  const windows = process.platform === 'win32'
  const entries = {
    gemini: join(bin, 'node_modules', '@google', 'gemini-cli', 'dist', 'index.js'),
    qwen: join(bin, 'node_modules', '@qwen-code', 'qwen-code', 'cli.js'),
  }
  for (const id of ['codex', 'agy', 'gemini', 'qwen', 'claude']) {
    const ext = windows ? (entries[id] ? '.cmd' : '.exe') : ''
    await writeFile(join(bin, id + ext), '', { mode: 0o700 })
  }
  for (const entry of Object.values(entries)) {
    await mkdir(dirname(entry), { recursive: true })
    await writeFile(entry, '')
  }
  const spawn = childProcess.spawn
  const calls = []
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    if (terminal) return terminal(file, args, options)
    const npm = file === process.execPath
    if (!npm) assert.equal(dirname(file), bin)
    const entry = npm && args.shift()
    const id = npm ? Object.keys(entries).find((key) => entries[key] === entry) : basename(file, '.exe')
    assert.ok(id)
    const child = spawn(process.execPath, ['-e', program, '--', id, ...args], options)
    calls.push({ id, args, options, child })
    return child
  })
  return calls
}

test('login avoids redirected input, output and error streams', () => {
  assert.equal(
    loginTarget('win32', () => false),
    'window',
  )
  for (const platform of ['linux', 'darwin']) {
    assert.equal(
      loginTarget(platform, () => true),
      'terminal',
    )
    for (const fd of [0, 1, 2])
      assert.equal(
        loginTarget(platform, (i) => i !== fd),
        null,
      )
  }
  assert.equal(
    loginTarget('other', () => true),
    null,
  )
})

test('interactive CLI login runs without a shell and reserves the terminal until exit', (t) => {
  const mock = t.mock.method(childProcess, 'spawn', () => new EventEmitter())
  const argv = ['/path with spaces/codex', 'login']
  assert.throws(() => spawnLogin(null, argv, '/tmp'))
  const child = spawnLogin('terminal', argv, '/tmp')
  assert.throws(() => spawnLogin('terminal', argv, '/tmp'))
  assert.equal(mock.mock.callCount(), 1)
  assert.deepEqual(mock.mock.calls[0].arguments, [
    argv[0],
    ['login'],
    { cwd: '/tmp', shell: false, stdio: 'inherit' },
  ])
  child.emit('close')
  spawnLogin('terminal', argv, '/tmp').emit('close')
  assert.equal(mock.mock.callCount(), 2)
})

test('login startup rejects errors, signals and early failures but accepts a successful handoff', async () => {
  for (const target of ['window', 'terminal']) {
    for (const [event, ...args] of [
      ['error', Error('launch failed')],
      ['exit', 1],
      ['exit', null, 'SIGTERM'],
      ['close', 2],
    ]) {
      const child = new EventEmitter()
      const start = waitForLoginStart(target, child)
      child.emit('spawn')
      child.emit(event, ...args)
      await assert.rejects(start)
    }
    const child = new EventEmitter()
    const start = waitForLoginStart(target, child)
    child.emit('spawn')
    child.emit('exit', 0)
    await start
  }
})

test('a running login returns after startup, but macOS waits for the open command to close', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const child = new EventEmitter()
  const failed = new EventEmitter()
  const terminal = new EventEmitter()
  const start = waitForLoginStart('window', child)
  const crash = waitForLoginStart('window', failed)
  const mac = waitForLoginStart('mac-window', terminal)
  child.emit('spawn')
  failed.emit('spawn')
  terminal.emit('spawn')
  terminal.emit('exit', 0)
  t.mock.timers.tick(1000)
  failed.emit('exit', 23)
  await assert.rejects(crash)
  t.mock.timers.tick(1000)
  await start
  terminal.emit('close', 1)
  await assert.rejects(mac)
})

test(
  'Windows login reports a launcher that really exits with an error',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const spawn = childProcess.spawn
    const exits = [23, 0]
    await fakeClients(t, '', (file, args, options) => {
      assert.equal(basename(file), 'conhost.exe')
      assert.equal(args[0], '--')
      // Exercise real spawn, exit and close events without opening a console or using an account.
      return spawn(process.execPath, ['-e', 'process.exit(' + exits.shift() + ')'], {
        cwd: options.cwd,
        stdio: 'ignore',
        windowsHide: true,
      })
    })
    await assert.rejects(openLogin('qwencli'), /无法打开登录窗口/)
    assert.equal(await openLogin('codex'), 'window')
    assert.equal(exits.length, 0)
  },
)

test('macOS checks the CLI exit even if Terminal accepted the command', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'concentus-terminal-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  t.mock.method(childProcess, 'spawn', () => new EventEmitter())
  const child = spawnLogin('mac-window', ['/usr/local/bin/agy', 'login'], cwd)
  const result = waitForLoginStart('mac-window', child)
  await writeFile(join(cwd, 'status'), '23')
  child.emit('close', 0)
  await assert.rejects(result, /Terminal/)
})

test('only a macOS desktop launch can open a separate Terminal for fixed CLI sign-ins', async (t) => {
  assert.equal(
    loginTarget('darwin', () => false, true),
    'mac-window',
  )
  assert.equal(
    loginTarget('darwin', () => false, false),
    null,
  )
  assert.equal(
    loginTarget('darwin', () => true, true),
    'terminal',
  )
  assert.equal(
    loginTarget('linux', () => false, true),
    null,
  )
  const cwd = await mkdtemp(join(tmpdir(), 'concentus-mac-login-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const mock = t.mock.method(childProcess, 'spawn', () => new EventEmitter())
  for (const argv of [
    ['codex', 'login'],
    ['/usr/bin/other'],
    ['/tmp/no\nway/codex', 'login'],
    ['/tmp/codex', 'login', '--extra'],
    ['/tmp/claude', 'auth login'],
    ['/tmp/agy', 'login; exit'],
  ])
    assert.throws(() => spawnLogin('mac-window', argv, cwd), /无效/)
  assert.equal(mock.mock.callCount(), 0)
  const launcher = join(cwd, 'SignIn.command')
  for (const [command, ...args] of [
    ['codex', 'login'],
    ['agy', 'login'],
    ['claude', 'auth', 'login'],
    ['gemini'],
    ['qwen'],
  ]) {
    const file = "/Users/a '$(echo bad) path/bin/" + command
    const child = spawnLogin('mac-window', [file, ...args], cwd)
    assert.deepEqual(mock.mock.calls.at(-1).arguments, [
      '/usr/bin/open',
      ['-a', '/System/Applications/Utilities/Terminal.app', launcher],
      { cwd, shell: false, stdio: 'ignore' },
    ])
    const script = await readFile(launcher, 'utf8')
    assert.ok(!script.includes(file))
    assert.equal(script.trim().split('\n').at(-1), ['"$client"', ...args].join(' '))
    assert.equal((await readFile(join(cwd, 'paths'), 'utf8')).split('\n')[0], file)
    child.emit('close', 1)
    assert.deepEqual(await readdir(cwd), [])
  }
})

test(
  'Terminal sign-in keeps quoted paths intact and cleans up after the client exits',
  {
    skip: process.platform === 'win32',
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "concentus '$(echo bad) test-"))
    t.after(() => rm(root, { recursive: true, force: true }))
    const cwd = await mkdtemp(join(root, 'login-'))
    const fake = join(root, 'claude')
    await writeFile(fake, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 })
    const mock = t.mock.method(childProcess, 'spawn', () => new EventEmitter())
    const child = spawnLogin('mac-window', [fake, 'auth', 'login'], cwd)
    const result = waitForLoginStart('mac-window', child)
    child.emit('close', 0)
    mock.mock.restore()
    assert.equal(
      childProcess.execFileSync('/bin/sh', [join(cwd, 'SignIn.command')], { encoding: 'utf8' }),
      'auth\nlogin\n',
    )
    await result
    assert.deepEqual(await readdir(root), ['claude'])
    const failed = await mkdtemp(join(root, 'failed-'))
    await writeFile(fake, '#!/bin/sh\nexit 23\n')
    t.mock.method(childProcess, 'spawn', () => new EventEmitter())
    const cli = spawnLogin('mac-window', [fake, 'auth', 'login'], failed)
    const login = waitForLoginStart('mac-window', cli)
    cli.emit('close', 0)
    assert.equal(childProcess.spawnSync('/bin/sh', [join(failed, 'SignIn.command')]).status, 23)
    await assert.rejects(login, /Terminal/)
    assert.deepEqual(await readdir(root), ['claude'])
  },
)

test('login only uses supported official clients and fixed arguments', async (t) => {
  const launches = []
  await fakeClients(t, '', (file, args, options) => {
    const processMock = new EventEmitter()
    processMock.unref = () => processMock.emit('close')
    launches.push({ file, args, options, child: processMock })
    queueMicrotask(() => {
      processMock.emit('spawn')
      processMock.emit('exit', 0)
    })
    return processMock
  })
  for (const bad of [
    'ollama',
    'codex login',
    '__proto__',
    'agy && echo',
    ['codex'],
    'qwen',
    'qwencli /auth',
  ]) {
    await assert.rejects(openLogin(bad), /不支持/)
  }
  assert.equal(launches.length, 0)
  if (!loginTarget()) {
    await assert.rejects(openLogin('codex'), /终端运行 codex login/)
    await assert.rejects(openLogin('qwencli'), /qwen.*\/auth/)
    assert.equal(launches.length, 0)
    return
  }
  const bin = process.env.PATH
  if (loginTarget() === 'terminal') {
    const commands = {
      codex: ['codex', 'login'],
      agy: ['agy', 'login'],
      claude: ['claude', 'auth', 'login'],
      gemini: ['gemini'],
      qwencli: ['qwen'],
    }
    for (const [id, [binary, ...args]] of Object.entries(commands)) {
      assert.equal(await openLogin(id), 'terminal')
      const launch = launches.at(-1)
      assert.equal(launch.file, join(bin, binary))
      assert.deepEqual(launch.args, args)
      launch.child.emit('close')
    }
    return
  }
  const expected = {
    codex: [join(bin, 'codex.exe'), 'login'],
    agy: [join(bin, 'agy.exe'), 'login'],
    claude: [join(bin, 'claude.exe'), 'auth', 'login'],
    gemini: [process.execPath, join(bin, 'node_modules', '@google', 'gemini-cli', 'dist', 'index.js')],
    qwencli: [process.execPath, join(bin, 'node_modules', '@qwen-code', 'qwen-code', 'cli.js')],
  }
  for (const [id, args] of Object.entries(expected)) {
    assert.equal(await openLogin(id), 'window')
    const launch = launches.at(-1)
    assert.equal(basename(launch.file), 'conhost.exe')
    assert.deepEqual(launch.args, ['--', ...args])
    assert.equal(launch.options.shell, false)
    assert.equal(launch.options.detached, true)
    assert.deepEqual(launch.options.stdio, ['pipe', 'ignore', 'ignore'])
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
  for (const service of services) {
    assert.equal(typeof service.desktopInstalled, 'boolean')
    assert.equal(typeof service.cliInstalled, 'boolean')
    if (service.id !== 'ollama') assert.equal(service.cliInstalled, true)
    assert.ok(!('command' in service))
  }
  const status = Object.fromEntries(services.map((s) => [s.id, s.status]))
  assert.deepEqual(status, {
    codex: 'ready',
    agy: 'login',
    gemini: 'installed',
    qwencli: 'installed',
    claude: 'ready',
    ollama: 'ready',
  })
  assert.deepEqual(services.find((s) => s.id === 'ollama').models, ['qwen:8b'])
  assert.match(services.find((s) => s.id === 'qwencli').detail, /登录状态待确认/)
  assert.match(services.find((s) => s.id === 'agy').detail, /模型连接/)
  for (const service of services) assert.doesNotMatch(service.detail, /终端运行|codex login|agy login/)
  assert.doesNotMatch(JSON.stringify(services), /private user/)
  assert.equal(calls.length, 3)
  assert.deepEqual(calls.find((c) => c.id === 'agy').args, ['login', '--status'])
})

test('only signed-in clients with an account picker can add exact models, with no inference', async (t) => {
  const calls = await fakeClients(
    t,
    `
    const [id, ...args] = process.argv.slice(1)
    if (args.includes('status') || args.includes('--status')) {
      if (id === 'codex') console.error('Logged in using ChatGPT')
    } else if (id === 'codex' && args.includes('debug')) {
      console.log(JSON.stringify({models:[{
        slug:'gpt-allowed',visibility:'list',input_modalities:['text'],supported_in_api:true,
        available_access_programs:{cyber:['standard']},
      }]}))
    } else if (id === 'agy' && args.includes('models')) {
      console.log(JSON.stringify({status:'SUCCESS',command:{name:'models',data:{
        models:[{id:'gemini-allowed',label:'Gemini Allowed'}]
      }}}))
    } else process.exitCode=1
  `,
  )
  const activity = createNetworkActivity()
  const rows = await probeClients(true, undefined, true, () => true, activity, true)
  assert.deepEqual(
    activity
      .snapshot()
      .map((r) => r.destination)
      .sort(),
    ['agy', 'codex'],
  )
  assert.ok(
    activity.snapshot().every((r) => r.initiator === 'manual' && r.purpose === 'list' && r.started === 1),
  )
  assert.deepEqual(rows.find((c) => c.id === 'codex').verifiedModels, ['gpt-allowed'])
  assert.deepEqual(rows.find((c) => c.id === 'agy').verifiedModels, ['gemini-allowed'])
  assert.deepEqual(rows.find((c) => c.id === 'claude').verifiedModels, [])
  assert.equal(calls.length, 5)
  const disabled = await probeClients(false)
  assert.ok(!disabled.some((c) => c.verifiedModels?.length))
  assert.equal(calls.length, 8)
  const card = await probeClients(true, undefined, true, () => true, activity, true, 'codex')
  assert.deepEqual(card.map((c) => c.id), ['codex'])
  assert.deepEqual(calls.slice(8).map((c) => c.id), ['codex', 'codex'])
  assert.ok(calls.every((c) => !c.args.includes('exec') && !c.args.includes('--prompt')))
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

test('Codex relay reads completed usage and the final message without leaking private events', async (t) => {
  const calls = await fakeClients(
    t,
    `
    const input = require('node:fs').readFileSync(0, 'utf8')
    console.error('secret')
    const emit = (event) => console.log(JSON.stringify(event))
    const item = (type, phase, text = 'secret') => emit({ type: 'item.completed', item: { type, phase, text } })
    emit({ type: 'turn.started' })
    item('reasoning')
    item('agent_message', 'commentary')
    if (input === 'done') {
      item('agent_message', 'final_answer', '可见的正文')
      emit({ type: 'turn.completed', usage: { output_tokens: 712, reasoning_output_tokens: 28 } })
    } else if (input === 'unfinished') emit({ type: 'turn.completed' })
    else {
      emit({
        type: 'turn.failed',
        error: { message: input === 'limit'
          ? "Codex ran out of room in the model's context window. Start a new thread."
          : "content_filter or quota error, secret" },
      })
      process.exitCode = 1
    }
  `,
  )
  const ask = (prompt) => invoke({ provider: 'codex', model: 'example', tokenLimit: 512, prompt })
  assert.deepEqual(await ask('done'), {
    text: '可见的正文',
    limited: false,
    limitApplied: false,
    outputTokens: 712,
  })
  const { args, options } = calls[0]
  assert.equal(options.shell, false)
  assert.deepEqual(args.slice(-2), ['--json', '-'])
  for (const flag of ['--ephemeral', '--ignore-user-config', 'read-only', '--no-subagents', 'shell_tool'])
    assert.ok(args.includes(flag))
  assert.deepEqual(await ask('limit'), { text: '', limited: true, limitApplied: false })
  for (const prompt of ['unfinished', 'blocked'])
    await assert.rejects(ask(prompt), (err) => /未完成/.test(err.message) && !/secret/.test(err.message))
  assert.equal(calls.length, 4)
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

const qwenProgram = String.raw`
  const input = require('node:fs').readFileSync(0, 'utf8');
  if (process.argv[1] !== 'qwen') process.exit(1);
  if (process.argv.includes('--help')) {
    if (input) process.exit(1);
    console.log('--safe-mode --max-tool-calls --exclude-tools --approval-mode --max-session-turns');
    process.exit(0);
  }
  if (input.includes('@') || input.trimStart().startsWith('/') || input.includes('\n/')) process.exit(1);
  const prompt = JSON.parse(input);
  const result = {
    type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', result: prompt,
  };
  if (prompt === 'cut') result.terminal_reason = 'max_tokens';
  if (prompt === 'error') result.is_error = true;
  if (prompt === 'tool') result.terminal_reason = 'tool_ended_turn';
  console.log(JSON.stringify([{ type: 'system', message: 'secret' }, result]));
`

test('Qwen Code uses subscription auth only when explicitly verified for the current session', async (t) => {
  const calls = await fakeClients(t, qwenProgram)
  await invoke({ provider: 'qwencli', prompt: 'test', model: 'verified', qwenSubscription: true })
  const { args } = calls.at(-1)
  assert.equal(args[args.indexOf('--auth-type') + 1], 'qwen-subscription')
  await invoke({ provider: 'qwencli', prompt: 'test' })
  assert.ok(!calls.at(-1).args.includes('--auth-type'))
})

test('Qwen Code uses fixed safety flags, literal stdin and only completed JSON results', async (t) => {
  const calls = await fakeClients(t, qwenProgram)
  const prompt = '/help\n/auth\n@private.txt\nuser@example.org\n第二行 & echo test'
  assert.equal(await invoke({ provider: 'qwencli', prompt, model: 'example-v1' }), prompt)
  const { args, options, id } = calls.at(-1)
  assert.equal(id, 'qwen')
  assert.equal(options.shell, false)
  assert.doesNotMatch(args.join(' '), /private.txt|第二行|--yolo|--json-schema/)
  assert.ok(args.includes('--safe-mode'))
  assert.equal(args[args.indexOf('--model') + 1], 'example-v1')
  assert.equal(args[args.indexOf('--approval-mode') + 1], 'plan')
  assert.equal(args[args.indexOf('--max-tool-calls') + 1], '0')
  assert.equal(args[args.indexOf('--max-session-turns') + 1], '1')
  assert.equal(args[args.indexOf('--exclude-tools') + 1], 'agent')
  assert.equal(args[args.indexOf('--output-format') + 1], 'json')
  await assert.rejects(access(options.cwd), { code: 'ENOENT' })
  for (const input of ['cut', 'error', 'tool']) {
    await assert.rejects(
      invoke({ provider: 'qwencli', prompt: input }),
      (error) => /未完成/.test(error.message) && !error.message.includes('secret'),
    )
  }
})

test('English Gemini and Qwen CLI instructions preserve literal private input and fixed tool policies', async (t) => {
  const calls = await fakeClients(
    t,
    String.raw`
    if (process.argv[1]==='gemini'){
      const input = require('node:fs').readFileSync(0,'utf8')
      if(input.includes('@') || input.startsWith('/') || !process.argv.includes('deny.toml')) process.exit(1)
      const first=input.indexOf('\n')
      const head=input.slice(0,first)
      const rest=input.slice(first+1)
      if (head !== 'Task' && !head.startsWith('Decode the escaped characters')) process.exit(1)
      console.log(JSON.stringify({response:head==='Task'?rest:JSON.parse(rest)}))
    } else {
      ${qwenProgram}
    }
  `,
  )
  const language = 'en'
  for (const provider of ['gemini', 'qwencli']) {
    for (const prompt of ['Private text', '/help\n@example.txt\n保留原文']) {
      assert.equal(await invoke({ provider, language, prompt }), prompt)
      const { args, options } = calls.at(-1)
      assert.equal(options.shell, false)
      assert.match(args[args.indexOf('--prompt') + 1], /Do not use tools/)
      assert.doesNotMatch(args.join(' '), /Private text|example.txt|[\u4e00-\u9fff]/)
      if (provider === 'qwencli') assert.equal(args[args.indexOf('--max-tool-calls') + 1], '0')
    }
  }
})

test('Qwen Code with no tool budget support never receives a task', async (t) => {
  const calls = await fakeClients(
    t,
    "console.log('--safe-mode --approval-mode --exclude-tools --max-session-turns')",
  )
  await assert.rejects(invoke({ provider: 'qwencli', prompt: 'private' }), /升级/)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].args, ['--help'])
})

test('Qwen Code relay treats a successful max_tokens result as limited, with no hard cap', async (t) => {
  await fakeClients(t, qwenProgram)
  const ask = (prompt) => invoke({ provider: 'qwencli', tokenLimit: 512, prompt })
  assert.deepEqual(await ask('cut'), { text: 'cut', limited: true, limitApplied: false })
  await assert.rejects(ask('error'), /未完成/)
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

test('Ollama sends num_predict and reports actual eval_count and explicit stop reason independently', async (t) => {
  const model = 'demo:8b'
  let reason = 'length'
  const limits = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/tags')) return Response.json({ models: [{ name: model }] })
    limits.push(JSON.parse(options.body).options?.num_predict)
    return Response.json({
      message: { content: '片段', thinking: 'private' },
      done: true,
      done_reason: reason,
      eval_count: 512,
    })
  })
  const ask = (tokenLimit) => invoke({ provider: 'ollama', model, tokenLimit, prompt: '请续写' })
  assert.deepEqual(await ask(512), { text: '片段', limited: true, limitApplied: true, outputTokens: 512 })
  await assert.rejects(ask(), /截断/)
  reason = 'stop'
  assert.deepEqual(await ask(512), { text: '片段', limited: false, limitApplied: true, outputTokens: 512 })
  reason = 'content_filter'
  await assert.rejects(ask(512), /未完成/)
  assert.deepEqual(limits, [512, undefined, 512, 512])
})
