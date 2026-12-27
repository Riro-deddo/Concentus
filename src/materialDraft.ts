import { allocateMaterials } from '../shared/materials.mjs'
import type { Draft } from './Composer'
import type { Spec } from './data'
import { t } from './i18n'

export type Material = {
  id: string
  name: string
  text: string
  to: string
  kind: 'file' | 'ocr' | 'history' | 'board' | 'web'
}
export const localMaterial = (name: string, text: string, kind: Material['kind']): Material => ({
  id: crypto.randomUUID(),
  name,
  text,
  to: '',
  kind,
})
export const unshare = (items?: Material[]) => items?.map((m) => (m.to ? { ...m, to: '' } : m))
export const hasInputs = (spec: Spec) => !!spec.sharedMaterial || spec.steps.some((s) => !!s.material)
export const cascading = (spec: Spec) =>
  !!(spec.team || spec.mode === 'relay') && spec.steps.some((s) => !!s.material)

function audience(d: Draft) {
  const slots = new Map(d.slots.map((s) => [s.id, s]))
  return JSON.stringify([
    d.mode,
    !!d.compare,
    !!d.auto,
    d.demo,
    d.lead,
    d.reviewer,
    d.selected.map((id) => {
      const s = slots.get(id)
      return [id, s?.provider, s?.model, s?.policy, s?.budget]
    }),
  ])
}
export function mergeDraft(draft: Draft, change: Partial<Draft>): Draft {
  const next = { ...draft, ...change }
  if ('materials' in change || !next.prompt.trim()) delete next.missingCards
  if (next.materials?.length && audience(draft) !== audience(next)) next.materials = unshare(next.materials)
  return next
}
export function attachToSpec(draft: Draft, spec: Spec) {
  if (!draft.materials?.some((m) => m.to)) return
  const { direct, sharedMaterial, materialEnds } = allocateMaterials(draft.materials, draft.selected)
  if (spec.team?.independent) spec.materialEnds = materialEnds
  spec.materialCounts = materialEnds.map((items) => items.length)
  if (sharedMaterial) spec.sharedMaterial = sharedMaterial
  spec.steps = spec.steps.map((s, i) => (direct[i] ? { ...s, material: direct[i] } : s))
}
export const inputError = () =>
  t(
    '请检查附件的收件人和正文。共享内容连同文件名合计最多 12000 个字符。',
    'Check attachment recipients and text. Shared content including file names is limited to 12,000 characters.',
  )
