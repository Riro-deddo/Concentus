import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseRouter } from '../server/feeds.mjs'
import routes from '../shared/routes.json' with { type: 'json' }

const reviewBranch = 'automation/catalog-review'
const reviewFile = 'docs/catalog-review.md'
const catalogFile = 'router.json'
const title = '复核 OpenRouter 模型目录与调用映射'
const publicFields = [
  'id',
  'name',
  'canonical',
  'context',
  'outputLimit',
  'inputPrice',
  'outputPrice',
  'expires',
  'created',
  'open',
]

// No score, credentials, upstream description, endpoints, or unrecognized fields in public outputs.
export function planCatalog(feed, previous, known = routes.models) {
  let models = []
  try {
    models = parseRouter(feed)
      .map((model) => Object.fromEntries(publicFields.map((key) => [key, model[key]])))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  } catch {
    // A successful HTTP response with a malformed body needs maintainer review.
  }
  const blocked = models.length < 50 || models.length < (previous?.models.length ?? 0) * 0.75
  const ids = new Set(models.map((model) => model.id))
  const missing = known
    .filter((m) => m.router && !ids.has(m.router))
    .map((m) => m.router)
    .sort()
  const reason = blocked
    ? '可用文本模型少于 50 款，或数量比上次减少超过四分之一。已保留原目录。请检查上游格式和数据完整性。'
    : missing.length
      ? '以下映射已从公开文本目录消失，请核对是否改名、下架或不再支持文本调用。\n\n' +
        missing.map((id) => '- `' + id + '`').join('\n')
      : ''
  return {
    count: models.length,
    blocked,
    changed: !blocked && JSON.stringify(models) !== JSON.stringify(previous?.models),
    models,
    report: reason
      ? '# ' +
        title +
        '\n\n' +
        reason +
        '\n\n核对 [OpenRouter 目录](https://openrouter.ai/api/v1/models) 与 `shared/routes.json`。仅在确认具体版本后修改映射并更新测试。\n'
      : '',
  }
}

async function publicFeed(fetchImpl) {
  const response = await fetchImpl('https://openrouter.ai/api/v1/models', {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  })
  if ([404, 410].includes(response.status)) return null
  if (!response.ok) throw Error('OpenRouter 暂时不可用，保留上次目录。HTTP ' + response.status)
  const chunks = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.length
    if (size > 8 * 1024 * 1024) return null
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    return null
  }
}

function repository(env, fetchImpl) {
  const repo = env.GITHUB_REPOSITORY
  async function api(path, method = 'GET', data) {
    const response = await fetchImpl('https://api.github.com/repos/' + repo + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: 'Bearer ' + env.GITHUB_TOKEN,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2026-03-10',
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
    if (response.status === 404 && path.startsWith('/contents/') && method === 'GET') return null
    if (!response.ok) throw Error('GitHub 操作失败，HTTP ' + response.status)
    return response.json()
  }
  async function file(path, branch) {
    const item = await api('/contents/' + path + '?ref=' + branch)
    if (!item) return null
    if (item.encoding !== 'base64' || !item.sha) throw Error('无法读取已有目录文件。')
    return { text: Buffer.from(item.content, 'base64').toString(), sha: item.sha }
  }
  function update(path, branch, sha, message, text) {
    return api('/contents/' + path, 'PUT', {
      branch,
      sha,
      message,
      content: Buffer.from(text).toString('base64'),
    })
  }
  const createBranch = (branch, sha) => api('/git/refs', 'POST', { ref: 'refs/heads/' + branch, sha })
  return {
    previous: () => file(catalogFile, 'catalog'),
    async publish(existing, text) {
      const message = '更新公开文本模型目录'
      if (existing) return update(catalogFile, 'catalog', existing.sha, message, text)
      // Start the data branch with a root commit containing only router.json.
      const tree = await api('/git/trees', 'POST', {
        tree: [{ path: catalogFile, mode: '100644', type: 'blob', content: text }],
      })
      const commit = await api('/git/commits', 'POST', { message, tree: tree.sha, parents: [] })
      await createBranch('catalog', commit.sha)
    },
    async review(report) {
      const prior = await file(reviewFile, reviewBranch)
      if (!prior) await createBranch(reviewBranch, env.GITHUB_SHA)
      if (prior?.text !== report) await update(reviewFile, reviewBranch, prior?.sha, title, report)
      const head = repo.split('/')[0] + ':' + reviewBranch
      const open = await api('/pulls?state=open&base=main&head=' + encodeURIComponent(head))
      if (!open.length)
        await api('/pulls', 'POST', {
          title,
          head: reviewBranch,
          base: 'main',
          draft: true,
          body: '请查看 `docs/catalog-review.md` 的最新差异。请人工核对映射，更新测试并移除报告后再合并。',
        })
    },
  }
}

export async function maintain({ env, fetchImpl = fetch, save }) {
  if (
    env.GITHUB_ACTIONS !== 'true' ||
    env.GITHUB_REF !== 'refs/heads/main' ||
    !env.GITHUB_TOKEN ||
    !env.GITHUB_SHA ||
    !/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY)
  )
    throw Error('仅允许在 main 分支的 GitHub Actions 中更新目录。')
  const git = repository(env, fetchImpl)
  const feed = await publicFeed(fetchImpl)
  const existing = await git.previous()
  const previous = existing ? JSON.parse(existing.text) : null
  if (existing && (previous?.schema !== 1 || !Array.isArray(previous.models)))
    throw Error('旧目录版本未知，未覆盖。')
  const plan = planCatalog(feed, previous)
  if (plan.report) {
    await save('catalog-review.md', plan.report)
    try {
      await git.review(plan.report)
    } catch (error) {
      console.warn(
        '::warning::' +
          error.message +
          '。请下载 catalog-review 或手动创建复核请求 https://github.com/' +
          env.GITHUB_REPOSITORY +
          '/compare/main...' +
          reviewBranch +
          '?expand=1',
      )
    }
  }
  if (plan.blocked) throw Error('目录异常，已保留上个版本，请查看 catalog-review。')
  if (plan.changed) {
    const text = JSON.stringify({ schema: 1, date: new Date().toISOString(), models: plan.models }) + '\n'
    try {
      await git.publish(existing, text)
    } catch (error) {
      await save(catalogFile, text)
      throw Error(error.message + '。请检查 catalog 分支写入权限，并下载 catalog-review 中的备用目录。')
    }
  }
  return plan
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env
  const plan = process.argv.includes('--publish')
    ? await maintain({
        env,
        save: async (name, text) => {
          const dir = join(env.RUNNER_TEMP, 'catalog-review')
          await mkdir(dir, { recursive: true })
          await writeFile(join(dir, name), text)
        },
      })
    : planCatalog(await publicFeed(fetch))
  console.log('公开文本模型 ' + plan.count + ' 款。' + (plan.report ? '需要复核。' : ''))
  if (plan.blocked) process.exitCode = 1
}
