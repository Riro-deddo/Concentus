import assert from 'node:assert/strict'
import test from 'node:test'
import { maskCredentials, scanPrivacy, teamSources } from '../shared/privacy-review.mjs'

test('privacy review flags embedded time zones and clock offsets without inferring a device location', () => {
  for (const text of [
    'Asia/Shanghai',
    '[America/Argentina/Buenos_Aires]',
    'Pacific/Auckland',
    'Europe/London',
    'Etc/GMT-8',
    'US/Eastern',
    '北京时间',
    '东八区',
    'India Standard Time',
    'GMT−03:30',
    'UTC +5:45',
    'UTC+8',
    'UTC-0700',
    '2026-12-21T11:34:50.123+08:00',
    '2026-12-21T01:02:03-0430',
    '09:30:00+08:00',
    '+0800',
    '-04:00',
    '{"timezoneOffset":-480}',
    '时区偏移：480',
  ])
    assert.deepEqual(scanPrivacy(text), ['timezone'], text)
  for (const text of [
    '2026-12-21T10:11:12Z',
    '2026-07-02 19:30',
    'UTC',
    'UTC+15 GMT-14:10 UTC+8:70',
    '100 - 50 = 50',
    'http://example.org/ 203.0.113.1 172.32.0.1 192.168.0.256',
    'outputTokens: 512',
    'const token = response.data.token',
    'const password = process.env.DB_PASSWORD',
    'API_KEY=$' + '{API_KEY}',
  ])
    assert.deepEqual(scanPrivacy(text), [], text)
})

test('only fixed risk identifiers are returned and masking changes neither input nor safe fields', () => {
  const safe = 'C:\\Users\\synthetic\\work 192.168.0.1 fe80::12 localhost UTC+8'
  assert.deepEqual(scanPrivacy(safe), ['path', 'network', 'timezone'])
  assert.deepEqual(scanPrivacy('/etc/hosts'), ['path'])
  assert.equal(maskCredentials(safe), safe)
  for (const secret of [
    'sk-' + 'test'.repeat(10),
    'ghp_' + 'T2'.repeat(18),
    'AIza' + 'U3'.repeat(18),
    'AKIA' + 'A4'.repeat(8),
    '-----BEGIN OPENSSH PRIVATE KEY-----\nTEST-ONLY\n-----END OPENSSH PRIVATE KEY-----',
    'Authorization: Bearer exampleToken98abcdef',
    'postgres://operator:demo-password-4321@db.invalid/data',
    '密码：42',
    'DB_PASSWORD="1234"',
    JSON.stringify({ history: JSON.stringify({ token: 'synthetic-marker-12345' }) }),
  ]) {
    const full = safe + '\n' + secret
    assert.deepEqual(scanPrivacy(full), ['path', 'network', 'timezone', 'credential'])
    assert.equal(maskCredentials(full), '••••••')
    assert.equal(full, safe + '\n' + secret)
  }
})

test('resume review uses only the remaining assignments and capped outgoing contexts', () => {
  const hidden = 's'.repeat(20_000) + ' UTC+8 ' + 'e'.repeat(60_000)
  const spec = {
    language: 'en',
    steps: [{}, {}],
    team: { reviewer: 0, rounds: 1 },
    resumeTeam: {
      tasks: ['left task', 'right task'],
      rows: [
        { index: 0, output: 'plan' },
        { index: 1, output: hidden },
      ],
    },
  }
  assert.deepEqual(teamSources({ ...spec, team: undefined }, [2]), [])
  assert.deepEqual(teamSources(spec, [2]), [{ kind: 'assignment', index: 2, text: 'right task', slots: [1] }])
  const later = teamSources(spec, [2, 3, 4, 5])
  assert.equal(later.length, 3)
  assert.match(later.at(-1).text, /middle omitted/)
  assert.deepEqual(scanPrivacy(later.at(-1).text), [])
  assert.deepEqual(later.at(-1).slots, [0, 1])
  spec.team.independent = true
  assert.deepEqual(teamSources(spec, [2]), [])
  spec.resumeTeam.rows.push({ index: 3, output: 'first reply' })
  assert.ok(teamSources(spec, [4]).every(({ index }) => index !== 3))
  assert.deepEqual(teamSources(spec, [4, 5]).at(-1).slots, [0])
})

test('blind resume keeps a participant’s own draft and peer reviews out of its review packet', () => {
  const spec = {
    steps: [{}, {}],
    team: { reviewer: 1, blind: true, rounds: 1, independent: true },
    resumeTeam: {
      rows: ['criteria', 'first', 'second', 'first review'].map((output, index) => ({ index, output })),
    },
  }
  assert.deepEqual(teamSources(spec, [2]), [])
  assert.deepEqual(
    teamSources(spec, [4]).map((f) => f.text),
    ['criteria', 'first'],
  )
  const final = teamSources(spec, [5])
  assert.deepEqual(
    final.map((f) => f.text),
    ['criteria', 'first', 'second', 'first review'],
  )
  assert.ok(final.every(({ slots }) => slots.length === 1 && slots[0] === 1))
})
