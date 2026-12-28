import { useState } from 'react'
import {
  inspect,
  runTask,
  sites,
  planTask,
  type Lang,
  type Mode,
  type Spec,
  type Step,
  type Usage,
  type Plan,
} from './engine.mjs'
import { containsConnectionKey, type Connection } from './api.mjs'
import type { Route } from './Directory'
import deepseek from '@lobehub/icons-static-svg/icons/deepseek-color.svg'
import doubao from '@lobehub/icons-static-svg/icons/doubao-color.svg'
import kimi from '@lobehub/icons-static-svg/icons/kimi-color.svg'

export const icons: Record<string, string> = { deepseekWeb: deepseek, doubaoWeb: doubao, moonshotWeb: kimi }
export const repo = 'https://github.com/Riro-deddo/Concentus'
export const external = { target: '_blank', rel: 'noopener noreferrer' }
export function apiId(id: string) {
  return id.startsWith('api:')
}
export function shortModel(id: string) {
  return id.replace(/^api:[0-9a-f]{16}:/, '')
}
export function labels(lang: Lang) {
  const t = (zh: string, en: string) => (lang === 'zh' ? zh : en)
  const name = (id: string) =>
    id === 'doubaoWeb' ? t('豆包', 'Doubao') : (sites.find((s) => s.id === id)?.name ?? shortModel(id))
  const mode: Record<Mode, string> = {
    auto: t('自动', 'Auto'),
    single: t('单模型', 'Single'),
    compare: t('并行对比', 'Compare'),
    team: t('协作讨论', 'Team'),
    relay: t('模型接力', 'Relay'),
  }
  return { t, name, mode }
}
export type Words = ReturnType<typeof labels>
export function displayId(id: string, words: Words) {
  return words.name(id)
}
export type Turn = Step & {
  reply: string
  submit?: (value: string) => void
  stream?: boolean
  failed?: boolean
}
export type Note = { text: string; target: string; used: number[] }
export type Job = Spec & {
  id: number
  plan: Plan
  turns: Turn[]
  controller: AbortController
  status: 'active' | 'done' | 'failed' | 'stopped'
  final?: string
  error?: string
  usage?: Usage
  notes: Note[]
  destinations: Record<string, string>
}
const boards = new WeakMap<AbortController, Note[]>()
let nextId = 0
export function useTasks(onRejected: (conn: Connection, error: unknown) => void) {
  const [jobs, setJobs] = useState<Job[]>([])
  const [selected, choose] = useState<number>()
  const current = jobs.find((job) => job.id === selected)
  function patch(id: number, change: (job: Job) => Job) {
    setJobs((all) => all.map((j) => (j.id === id ? change(j) : j)))
  }
  function updateTurn(id: number, index: number, change: Partial<Turn>) {
    patch(id, (j) => ({
      ...j,
      turns: j.turns.map((turn) => (turn.index === index ? { ...turn, ...change } : turn)),
    }))
  }
  function begin(spec: Spec, routes: Map<string, Route>, opening: string) {
    const id = ++nextId
    const controller = new AbortController()
    const plan = planTask(spec)
    const { t, name } = labels(spec.lang)
    const notes: Note[] = opening ? [{ text: opening, target: '', used: [] }] : []
    const targets = plan.ids.filter(apiId)
    const destinations = Object.fromEntries(
      targets.map((key) => [key, new URL(routes.get(key)!.conn.baseURL).host]),
    )
    const job: Job = {
      ...spec,
      id,
      controller,
      plan,
      destinations,
      turns: [],
      notes: [...notes],
      status: 'active',
    }
    boards.set(controller, notes)
    setJobs((all) => [job, ...all])
    choose(id)
    const accepted = new Set<number>()
    const add = (turn: Turn) =>
      patch(id, (j) => ({ ...j, turns: [...j.turns, turn].sort((a, b) => a.index - b.index) }))
    function wait(step: Step) {
      return new Promise<string>((resolve) =>
        add({
          ...step,
          reply: '',
          submit: (value) => {
            if (step.forward) accepted.add(step.index)
            resolve(value)
          },
        }),
      )
    }
    void runTask(spec, controller.signal, wait, {
      approved: targets,
      confirmPrivate: (step) =>
        confirm(
          name(step.id) +
            t(
              ' 的本步任务可能包含本机信息。确认发送？',
              ' may receive device details in this step. Send it?',
            ),
        ),
      confirmManual: (step) => accepted.delete(step.index),
      notes: (step) => {
        const active = notes.filter((n) => !n.target || n.target === step.id)
        if (!active.length) return ''
        for (const note of active) notes[notes.indexOf(note)] = { ...note, used: [...note.used, step.index] }
        patch(id, (j) => ({ ...j, notes: [...notes] }))
        return active.map((n) => n.text).join('\n')
      },
      onUsage: (usage) => patch(id, (j) => ({ ...j, usage })),
      async call(step, options) {
        const route = routes.get(step.id)
        if (!route || containsConnectionKey(step.prompt))
          throw Error(t('请核对所选连接和发送内容。', 'Check the selected connection and prompt.'))
        const { conn, model } = route
        add({ ...step, reply: '', stream: true })
        let preview = ''
        let last = 0
        const result = await conn
          .chat({
            ...options,
            model: model.id,
            prompt: step.prompt,
            onDelta: (delta) => {
              if (options.signal.aborted) return
              preview = (preview + delta).slice(-2500)
              const now = performance.now()
              if (now - last > 90 && !containsConnectionKey(preview) && inspect(preview) !== 'secret') {
                updateTurn(id, step.index, { reply: preview })
                last = now
              }
            },
          })
          .catch((error: unknown) => {
            onRejected(conn, error)
            throw error
          })
        options.signal.throwIfAborted()
        if (
          (!result.text && !result.limited) ||
          result.text.length > 64000 ||
          problem(result.text, labels(spec.lang)).block
        ) {
          throw Error(
            t('回复为空、过长或疑似含密钥，未转发。', 'An empty, oversized or sensitive reply was blocked.'),
          )
        }
        updateTurn(id, step.index, { reply: result.text, stream: false })
        return result
      },
    }).then(
      (final) => patch(id, (j) => ({ ...j, status: 'done', final })),
      (error) => {
        const stopped = controller.signal.aborted
        const message =
          error instanceof Error && !containsConnectionKey(error.message) && !inspect(error.message)
            ? error.message
            : t('请求失败，请检查连接。', 'Request failed. Check your connection.')
        patch(id, (j) => ({
          ...j,
          status: stopped ? 'stopped' : 'failed',
          error: stopped
            ? t('已停止，已发送的请求仍可能计费。', 'Stopped. Sent requests may still be billed.')
            : message,
          turns: j.turns.map((turn) =>
            turn.stream || turn.submit
              ? { ...turn, reply: '', failed: true, stream: false, submit: undefined }
              : turn,
          ),
        }))
      },
    )
    return job
  }
  function edit(job: Job, index: number, reply: string, submit = false, forward = false) {
    const pending = job.turns.find((t) => t.index === index)
    if (
      !pending?.submit ||
      job.controller.signal.aborted ||
      job.status !== 'active' ||
      (submit && pending.forward && !forward)
    )
      return
    updateTurn(job.id, index, { reply, submit: submit ? undefined : pending.submit })
    if (submit) pending.submit(reply)
  }
  function remove(job: Job) {
    job.controller.abort()
    setJobs((all) => all.filter((j) => j.id !== job.id))
    if (selected === job.id) choose(undefined)
  }
  function post(job: Job, text: string, target: string, drop?: number) {
    const notes = boards.get(job.controller)
    if (!notes || job.controller.signal.aborted || job.status !== 'active') return
    if (drop !== undefined) notes.splice(drop, 1)
    else notes.push({ text, target, used: [] })
    patch(job.id, (j) => ({ ...j, notes: [...notes] }))
  }
  return { jobs, current, choose, begin, edit, remove, post }
}
export function problem(text: string, words: Words) {
  const { t } = words
  if (text.includes('\0')) return { block: true, message: t('只支持纯文本。', 'Use plain text only.') }
  const reason = inspect(text)
  if (reason === 'secret' || containsConnectionKey(text))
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
      return !turn.cross ? t('独立作答', 'Independent answer') : t('交叉讨论', 'Peer review')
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
    if (turn.submit || turn.failed || turn.stream || !turn.reply) continue
    lines.push('## ' + name(turn.id) + ' · ' + stageLabel(job, turn, words), block(turn.reply))
  }
  if (job.final && job.plan.mode !== 'single')
    lines.push('## ' + t('最终结果', 'Final result'), block(job.final))
  const url = URL.createObjectURL(
    new Blob([lines.join('\n\n') + '\n'], { type: 'text/markdown;charset=utf-8' }),
  )
  const link = document.createElement('a')
  link.download = 'Concentus-' + job.id + '.md'
  link.href = url
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}
