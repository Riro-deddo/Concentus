import { confirmedModels } from './policy.mjs'
import { validModel } from './model-id.mjs'
import cloud from './cloud.json' with { type: 'json' }

const defaults = new Set(['codex', 'agy', 'claude', 'qwencli', 'gemini'])
const automatic = new Set([...defaults, 'ollama', 'openwebui', 'pangu', ...Object.keys(cloud)])

export function validWorkspaceStep(step) {
  return (
    automatic.has(step?.provider) &&
    typeof step.model === 'string' &&
    (step.model ? validModel.test(step.model) : defaults.has(step.provider))
  )
}

// Use the same allowlist in the picker and before sending files. Catalog entries,
// saved preferences and a manual website sign-in are not account permissions.
export function workspaceChoices(clients) {
  const choices = []
  for (const client of clients) {
    const { id: provider, status, workspaceDefault } = client
    if (!automatic.has(provider) || client.qwenBlocked) continue
    const probeless = status === 'installed' && (provider === 'qwencli' || provider === 'gemini')
    if (status !== 'ready' && !probeless && !(provider === 'openrouter' && status === 'configured')) continue
    if (defaults.has(provider) && (status === 'ready' || workspaceDefault === true))
      choices.push({ provider, model: '' })
    for (const model of new Set(confirmedModels(client))) choices.push({ provider, model })
  }
  return choices
}
