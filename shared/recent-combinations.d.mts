import type { Run } from '../src/data'
import type { SavedFlow } from './saved-flows.mjs'

export function recentCombinations(runs: Run[], providers: object): SavedFlow[]
export function hideRecent(runs: Run[], providers: object, flow?: SavedFlow): Run[]
