export const materialLimit: number
export function materialName(name: string): string
export function validMaterials(input: { sharedMaterial?: string; steps: { material?: string }[] }): boolean
export function allocateMaterials(
  files: { name: string; text: string; to: string }[] | undefined,
  selected: string[],
): { sharedMaterial: string | undefined; direct: (string | undefined)[]; materialEnds: number[][] }
export function materialPrompt(
  spec: { sharedMaterial?: string; steps: { material?: string }[]; language?: string },
  index: number,
  prompt: string,
): string
