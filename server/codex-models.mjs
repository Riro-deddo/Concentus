import { validModel } from './engine.mjs'

// Codex can return its bundled catalog when account discovery is unavailable.
// Only expose visible text models with explicit standard access for this caller.
export function parseCodexModels(output) {
  if (typeof output !== 'string' || Buffer.byteLength(output) > 8 * 1024 * 1024) return []
  let catalog
  try {
    catalog = JSON.parse(output)
  } catch {
    return []
  }
  if (catalog?.error || !Array.isArray(catalog?.models) || catalog.models.length > 1000) return []
  const ids = new Set()
  for (const model of catalog.models) {
    const programs = model?.available_access_programs?.cyber
    if (
      model?.visibility === 'list' &&
      model.supported_in_api === true &&
      Array.isArray(programs) &&
      programs.includes('standard') &&
      Array.isArray(model.input_modalities) &&
      model.input_modalities.includes('text') &&
      typeof model.slug === 'string' &&
      validModel.test(model.slug)
    ) {
      ids.add(model.slug)
    }
  }
  return [...ids]
}
