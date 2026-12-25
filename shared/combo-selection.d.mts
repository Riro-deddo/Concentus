import type { Draft } from '../src/Composer'
import type { Mode } from '../src/data'

export function comboMode(draft: Draft, mode: Mode | 'compare' | 'auto'): Draft
export function discussionChoice(value: string): Pick<Draft, 'rounds' | 'live' | 'blind' | 'callBudget'>
export function comboToggle(draft: Draft, id: string): Draft
export function comboMove(draft: Draft, index: number, by: -1 | 1): Draft
