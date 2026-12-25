import type { Draft } from './Composer'
import type { Run } from './data'
import { cleanProfiles, type Profiles } from '../shared/model-performance.mjs'
import { learnTask } from '../shared/answer-review.mjs'

const key = 'concentus:model-performance:v1'
let last: string | null = null
let cached: Profiles = []

export function readProfiles(): Profiles {
  try {
    const value = localStorage.getItem(key)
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

export function rememberTask(run: Run) {
  try {
    const prior = readProfiles()
    const updated = learnTask(prior, run)
    if (updated !== prior) localStorage.setItem(key, JSON.stringify(updated))
  } catch {
    // A full or unavailable profile store must never prevent saving an answer.
  }
}

export function clearProfiles() {
  localStorage.removeItem(key)
  last = null
  cached = []
}
