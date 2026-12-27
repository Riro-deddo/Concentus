import type { Spec, Provider } from '../src/data'

type PlannedCall = { index: number; review?: boolean }
export function connectionPlan(
  spec: Spec,
  available?: (provider: Provider) => number,
): {
  required: PlannedCall[]
  optional: PlannedCall[]
  slots: number
  routes: Map<
    Provider,
    { left: number; required: number; review: number; optional: number; capacity: number }
  >
  maximum: number
}
