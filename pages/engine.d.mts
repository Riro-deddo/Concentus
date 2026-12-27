export type Mode = 'single' | 'compare' | 'relay' | 'team'
export type Lang = 'zh' | 'en'
export type SiteId = 'deepseekWeb' | 'doubaoWeb' | 'moonshotWeb'
export type Step = {
  index: number
  id: SiteId
  prompt: string
  stage: 'answer' | 'lead' | 'member' | 'review' | 'relay'
}
export type Spec = { mode: Mode; ids: SiteId[]; prompt: string; lang: Lang; limit: number }
export const sites: readonly { id: SiteId; name: string; url: string }[]
export function inspect(text: string): 'secret' | 'private' | ''
export function runTask(
  spec: Spec,
  signal: AbortSignal,
  onStep: (step: Step) => Promise<string>,
): Promise<string | undefined>
