import type { Spec, Result, Step, Run } from '../src/data'
import type { Profiles } from './model-performance.mjs'
export function correctionRequest(spec: Spec, row: Result, backup?: Step): Spec | undefined
export function learnTask(profiles: Profiles, run: Run): Profiles
