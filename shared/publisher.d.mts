export type ModelIdentity = {
  provider: string | null
  model: string
  router?: string
  slug?: string
  creator?: string
}
export function publisherKey(model: ModelIdentity): string
export function brandKey(value: string): string
