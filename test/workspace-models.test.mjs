import assert from 'node:assert/strict'
import test from 'node:test'
import { workspaceChoices } from '../shared/workspace-models.mjs'
import { runModels } from '../server/workspace-team.mjs'

test('workspace choices require verified access and never infer permission from an API preset or manual site', () => {
  const ready = (id) => ({ id, status: 'ready', models: ['preset'], verifiedModels: ['v', 'v', 'bad id'] })
  const expected = (provider, model = 'v') => ({ provider, model })
  assert.deepEqual(
    workspaceChoices([
      ready('codex'),
      { ...ready('agy'), status: 'login' },
      ready('claude'),
      ready('ollama'),
      { ...ready('openrouter'), status: 'configured' },
      { ...ready('deepseek'), status: 'configured', verifiedModels: [], accountModels: ['v'] },
      { ...ready('qwencli'), status: 'installed' },
      { ...ready('gemini'), status: 'installed', workspaceDefault: true, verifiedModels: [] },
      { ...ready('openwebui'), status: 'login' },
      ready('pangu'),
      ready('unknown'),
      { ...ready('deepseekWeb'), status: 'web' },
    ]),
    [
      expected('codex', ''),
      expected('codex'),
      expected('claude', ''),
      expected('claude'),
      expected('ollama'),
      expected('openrouter'),
      expected('qwencli'),
      expected('gemini', ''),
      expected('pangu'),
    ],
  )
})

test('a larger team respects local capacity and only the requested reviewer integrates the contributions', async () => {
  const steps = Array.from({ length: 8 }, (_, index) => ({ provider: 'qwen', model: 'coder-' + index }))
  const task = { prompt: 'Review code', language: 'en', mode: 'read', steps, team: { lead: 3, reviewer: 6 } }
  let active = 0
  let max = 0
  const clients = {
    discover: async () => [{ id: 'qwen', status: 'ready', verifiedModels: steps.map((m) => m.model) }],
    invoke: async ({ model, prompt }) => {
      const data = JSON.parse(prompt.split('\n').at(-1))
      if (data.members && model === 'coder-3')
        return JSON.stringify({ tasks: data.members.map((id) => ({ id, task: 'Review ' + id })) })
      if (data.contributions && model === 'coder-6')
        return data.contributions.map((c) => c.contribution).join(' ')
      max = Math.max(max, ++active)
      await new Promise((resolve) => setImmediate(resolve))
      active--
      return model
    },
  }
  const results = await runModels(clients, task, [], new AbortController().signal, undefined, () => ({
    cores: 1,
  }))
  assert.equal(max, 2)
  assert.equal(results.reports.length, 10)
  assert.equal(results.text, steps.map((s) => s.model).join(' '))
})
