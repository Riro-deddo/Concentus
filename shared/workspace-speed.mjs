// Keep the cost shown before starting identical to the server's route.
export function workspacePolicy({ speed = 'balanced', steps, paths = [], prompt = '' }) {
  const n = steps.length
  if (n < 2) return { calls: n, localPlan: false, peerReview: false }
  const complex =
    paths.length > 3 ||
    prompt.length > 1600 ||
    /跨模块|跨服务|系统架构|数据迁移|大规模重构|安全审计|全项目|全仓库|重构整个|\b(architecture|migration|migrate|cross-module|repository-wide|security audit|multi-service)\b/i.test(
      prompt,
    )
  const localPlan = speed === 'fast' || (speed === 'balanced' && !complex)
  const peerReview = speed === 'deep'
  // In fast mode the reviewer implements their part during the final call.
  const calls = n + (localPlan ? 0 : 1) + (speed === 'fast' ? 0 : 1) + (peerReview ? n : 0)
  return { calls, localPlan, peerReview }
}
