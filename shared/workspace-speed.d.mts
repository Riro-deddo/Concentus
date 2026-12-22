export type WorkspaceSpeed = 'fast' | 'balanced' | 'deep'
export function workspacePolicy(task: {
  speed: WorkspaceSpeed
  steps: readonly unknown[]
  paths: readonly string[]
  prompt: string
  mode: string
}): { calls: number; localPlan: boolean; peerReview: boolean }
