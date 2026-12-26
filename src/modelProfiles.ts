import type { Draft } from './Composer'
import { cleanProfiles, type Profiles } from '../shared/model-performance.mjs'

export const profileKey = 'concentus:model-performance:v1'
let last: string | null = null
let cached: Profiles = []

export function readProfiles(): Profiles {
  try {
    const value = localStorage.getItem(profileKey)
    if (!value) return []
    if (value !== last) {
      cached = cleanProfiles(JSON.parse(value))
      last = value
    }
    return cached
  } catch {
    return []
  }
}

export function routingContext(draft: Draft) {
  return {
    models: Object.fromEntries(draft.slots.map((s) => [s.id, s])),
    profiles: draft.demo ? [] : readProfiles(),
  }
}

export function clearProfiles() {
  localStorage.removeItem(profileKey)
  last = null
  cached = []
}
