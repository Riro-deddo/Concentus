const parts = [
  ['提出读书会主题', '主题为「书里的一座城」。'],
  ['为主题设计讨论问题', '如果你能走进书中的城市，第一站会去哪里？'],
  ['设计开场活动', '每人用一句话描述一个书中的地点。'],
  ['安排时间', '破冰 5 分钟，讨论 30 分钟，分享 10 分钟。'],
  ['列出所需材料', '准备书签、便签与一张地图。'],
  ['拟写邀请语', '带一本书，来一场纸上旅行吧。'],
]
const themes = ['建筑', '食物', '声音', '天气', '交通', '色彩', '人物', '植物']

function part(i) {
  if (parts[i]) return parts[i]
  const group = i - parts.length
  const topic = themes[group % themes.length]
  return [
    '为第 ' + (group + 1) + ' 组设计讨论题',
    '第 ' + (group + 1) + ' 组聊聊这座城的' + topic + '，哪一段描写让你印象最深？',
  ]
}

export function sampleTask(spec, index) {
  if (spec.team) {
    if (index === 0)
      return JSON.stringify({ tasks: spec.steps.map((_, i) => ({ id: i + 1, task: part(i)[0] })) })
    if (index <= spec.steps.length) return part(index - 1)[1]
    return '离线演练 · 示例汇总\n\n' + spec.steps.map((_, i) => part(i)[1]).join('\n')
  }
  if (!index)
    return '离线演练 · 示例续写\n\n书里的一座城。\n<concentus-handoff>{"progress":"已完成主题","next":"补充讨论问题"}</concentus-handoff>'
  return '如果你能走进书中的城市，第一站会去哪里？'
}
