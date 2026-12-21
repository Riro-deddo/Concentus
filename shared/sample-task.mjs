import { translator } from './language.mjs'

export function sampleAnswer(spec, index, previous = '') {
  const t = translator(spec.language)
  const head = t(
    `离线演练 · 第 ${index + 1} 步（未调用模型）\n\n`,
    `Offline demo · Step ${index + 1} (no model calls)\n\n`,
  )
  const sample = spec.prompt.length > 120 ? spec.prompt.slice(0, 120) + '…' : spec.prompt
  const context = previous
    ? t(
        `已接收上一棒的 ${previous.length} 个字符。\n`,
        `Received ${previous.length} characters from the previous step.\n`,
      )
    : ''
  const role =
    spec.mode === 'relay'
      ? spec.steps[index].instruction || t('按默认要求处理', 'Follow the default instructions')
      : t('独立处理', 'Work independently')
  return head + context + role + t('\n任务片段\n', '\nTask excerpt\n') + sample
}

const parts = [
  ['提出读书会主题', '主题为「书里的一座城」。'],
  ['为主题设计讨论问题', '如果你能走进书中的城市，第一站会去哪里？'],
  ['设计开场活动', '每人用一句话描述一个书中的地点。'],
  ['安排时间', '破冰 5 分钟，讨论 30 分钟，分享 10 分钟。'],
  ['列出所需材料', '准备书签、便签与一张地图。'],
  ['拟写邀请语', '带一本书，来一场纸上旅行吧。'],
]
const englishParts = [
  ['Choose a theme for the book club', 'The theme is “A City in a Book”.'],
  ['Suggest a discussion question', 'If you could step into a city from a book, where would you go first?'],
  ['Plan an opening activity', 'Ask each person to describe a place from the book in one sentence.'],
  ['Set a schedule', 'Allow 5 minutes to break the ice, 30 for discussion and 10 for sharing.'],
  ['List the supplies', 'Bring bookmarks, sticky notes and a map.'],
  ['Draft an invitation', 'Bring a book and explore a city on paper with us.'],
]
const themes = ['建筑', '食物', '声音', '天气', '交通', '色彩', '人物', '植物']
const englishThemes = [
  'architecture',
  'food',
  'sounds',
  'weather',
  'transport',
  'colors',
  'residents',
  'plants',
]

export function sampleTask(spec, index) {
  const t = translator(spec.language)
  const prompts = spec.language === 'en' ? englishParts : parts
  const topics = spec.language === 'en' ? englishThemes : themes
  function part(i) {
    if (prompts[i]) return prompts[i]
    const group = i - prompts.length + 1
    const topic = topics[(group - 1) % topics.length]
    return [
      t(`为第 ${group} 组设计讨论题`, `Write a discussion question for group ${group}`),
      t(
        `第 ${group} 组聊聊这座城的${topic}，哪一段描写让你印象最深？`,
        `Group ${group}, which description of the city's ${topic} stays with you?`,
      ),
    ]
  }

  if (spec.team) {
    if (index === 0)
      return JSON.stringify({ tasks: spec.steps.map((_, i) => ({ id: i + 1, task: part(i)[0] })) })
    if (index <= spec.steps.length) return part(index - 1)[1]
    return (
      t('离线演练 · 示例汇总\n\n', 'Offline demo · Sample summary\n\n') +
      spec.steps.map((_, i) => part(i)[1]).join('\n')
    )
  }
  if (!index)
    return t(
      '离线演练 · 示例续写\n\n书里的一座城。\n<concentus-handoff>{"progress":"已完成主题","next":"补充讨论问题"}</concentus-handoff>',
      'Offline demo · Sample relay\n\nA City in a Book\n<concentus-handoff>{"progress":"Theme chosen","next":"Add a discussion question"}</concentus-handoff>',
    )
  return part(1)[1]
}
