import { useState } from 'react'
import {
  inspect,
  runTask,
  sites,
  type Lang,
  type Mode,
  type SiteId,
  type Spec,
  type Step,
} from './engine.mjs'
import deepseek from '@lobehub/icons-static-svg/icons/deepseek-color.svg'
import doubao from '@lobehub/icons-static-svg/icons/doubao-color.svg'
import kimi from '@lobehub/icons-static-svg/icons/kimi-color.svg'

export const icons = { deepseekWeb: deepseek, doubaoWeb: doubao, moonshotWeb: kimi }
export const repo = 'https://github.com/Riro-deddo/Concentus'
export const external = { target: '_blank', rel: 'noopener noreferrer' }
export function labels(lang: Lang) {
  const t = (zh: string, en: string) => (lang === 'zh' ? zh : en)
  const name = (id: SiteId) =>
    id === 'doubaoWeb' ? t('豆包', 'Doubao') : sites.find((s) => s.id === id)!.name
  const mode: Record<Mode, string> = {
    single: t('单模型', 'Single'),
    compare: t('并行对比', 'Compare'),
    team: t('协作讨论', 'Team'),
    relay: t('模型接力', 'Relay'),
  }
  return { t, name, mode }
}
export type Words = ReturnType<typeof labels>
export type Turn = Step & { reply: string; submit?: (value: string) => void }
export type Job = Spec & {
  id: number
  turns: Turn[]
  controller: AbortController
  status: 'active' | 'done' | 'failed'
  final?: string
  error?: string
}

let nextId = 0
export function useTasks() {
  const [jobs, setJobs] = useState<Job[]>([])
  const [selected, choose] = useState<number>()
  const current = jobs.find((job) => job.id === selected)
  function patch(id: number, change: (job: Job) => Job) {
    setJobs((all) => all.map((job) => (job.id === id ? change(job) : job)))
  }
  function begin(spec: Spec) {
    const id = ++nextId
    const controller = new AbortController()
    const job: Job = { ...spec, id, controller, turns: [], status: 'active' }
    setJobs((all) => [job, ...all])
    choose(id)
    const waitForUser = (step: Step) =>
      new Promise<string>((resolve) => {
        const turn: Turn = { ...step, reply: '', submit: resolve }
        patch(id, (j) => ({ ...j, turns: [...j.turns, turn].sort((a, b) => a.index - b.index) }))
      })
    void runTask(spec, controller.signal, waitForUser).then(
      (final) => patch(id, (j) => ({ ...j, status: 'done', final })),
      (error) => {
        if (!controller.signal.aborted)
          patch(id, (j) => ({
            ...j,
            status: 'failed',
            error: error.message,
            turns: j.turns.map((turn) => ({ ...turn, submit: undefined })),
          }))
      },
    )
  }
  function edit(job: Job, index: number, reply: string, submit = false) {
    const pending = job.turns.find((t) => t.index === index)
    if (!pending?.submit || job.controller.signal.aborted || job.status !== 'active') return
    patch(job.id, (j) => ({
      ...j,
      turns: j.turns.map((turn) =>
        turn.index === index ? { ...turn, reply, submit: submit ? undefined : turn.submit } : turn,
      ),
    }))
    if (submit) pending.submit(reply)
  }
  function remove(job: Job) {
    job.controller.abort()
    setJobs((all) => all.filter((j) => j.id !== job.id))
    if (selected === job.id) choose(undefined)
  }
  return { jobs, current, choose, begin, edit, remove }
}

export function problem(text: string, words: Words) {
  const { t } = words
  if (text.includes('\0')) return { block: true, message: t('只支持纯文本。', 'Use plain text only.') }
  const reason = inspect(text)
  if (reason === 'secret')
    return {
      block: true,
      message: t(
        '内容疑似包含密钥或密码，请先移除。',
        'Remove possible keys or passwords before continuing.',
      ),
    }
  if (reason === 'private')
    return {
      block: false,
      message: t('可能含有本机信息，发送前请核对。', 'Review possible device details before sharing.'),
    }
  return { block: false, message: '' }
}

export function stageLabel(job: Job, turn: Turn, { t }: Words) {
  switch (turn.stage) {
    case 'lead':
      return t('审查重点', 'Review focus')
    case 'member':
      return turn.index <= job.ids.length ? t('独立作答', 'Independent answer') : t('交叉讨论', 'Peer review')
    case 'review':
      return t('检验汇总', 'Synthesis')
    case 'relay':
      return t('接力', 'Relay') + ' ' + (turn.index + 1) + ' / ' + job.ids.length
    default:
      return t('回答', 'Answer')
  }
}

export function download(job: Job, words: Words) {
  const { t, name, mode } = words
  // Indented blocks preserve user text as text, including HTML and backticks.
  const block = (text: string) =>
    text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => '    ' + line)
      .join('\n')
  const lines = ['# Concentus · ' + mode[job.mode], block(job.prompt)]
  for (const turn of job.turns) {
    if (turn.submit || !turn.reply) continue
    lines.push('## ' + name(turn.id) + ' · ' + stageLabel(job, turn, words), block(turn.reply))
  }
  if (job.final && job.mode !== 'single') lines.push('## ' + t('最终结果', 'Final result'), block(job.final))
  const url = URL.createObjectURL(
    new Blob([lines.join('\n\n') + '\n'], { type: 'text/markdown;charset=utf-8' }),
  )
  const link = document.createElement('a')
  link.download = 'Concentus-' + job.id + '.md'
  link.href = url
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}
