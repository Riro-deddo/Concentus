export type PrivacyRisk = 'path' | 'network' | 'timezone' | 'credential' | 'identity'
export function scanPrivacy(text: string): PrivacyRisk[]
export function maskCredentials(text: string): string
export function sensitiveText(text: string, known?: (text: string) => boolean): boolean
export function teamSources(
  spec: import('../src/data').Spec,
  pending: number[],
): {
  kind: 'criteria' | 'assignment' | 'reply'
  index: number
  text: string
  slots: number[]
}[]
