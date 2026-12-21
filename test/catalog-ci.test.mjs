import assert from 'node:assert/strict'
import test from 'node:test'
import { maintain, planCatalog } from '../scripts/catalog.mjs'
import routes from '../shared/routes.json' with { type: 'json' }

const ids = routes.models.map((m) => m.router).filter(Boolean)
function sample(count = 100) {
  return {
    data: Array.from({ length: count }, (_, i) => {
      const id = ids[i] ?? 'test/sample-' + i
      return {
        id,
        canonical_slug: id,
        name: 'Sample ' + i,
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        benchmarks: { artificial_analysis: { intelligence_index: 39 } },
        context_length: 4096,
        apiKey: 'must-not-be-published',
      }
    }),
  }
}

test('the public backup is stable under score and ordering changes, excluding all unlisted fields', () => {
  const feed = sample()
  const plan = planCatalog(feed)
  assert.equal(plan.report, '')
  assert.equal(plan.changed, true)
  assert.deepEqual(Object.keys(plan.models[0]), [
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
  ])
  assert.doesNotMatch(JSON.stringify(plan), /must-not-be-published|score|benchmark/)
  feed.data.reverse()
  feed.data[0].benchmarks.artificial_analysis.intelligence_index = 70
  assert.equal(planCatalog(feed, plan).changed, false)
  feed.data[0].context_length = 8192
  assert.equal(planCatalog(feed, plan).changed, true)
})

test('structural changes and major shrinkage stop publication; a missing route gets a focused report', () => {
  const previous = planCatalog(sample())
  for (const input of [null, {}, sample(74)]) assert.ok(planCatalog(input, previous).blocked)
  assert.ok(planCatalog(sample(49)).blocked)
  assert.ok(!planCatalog(sample(75), previous).blocked)
  const feed = sample()
  const lost = feed.data.shift()
  const next = planCatalog(feed, previous)
  assert.equal(next.blocked, false)
  assert.ok(next.report.includes(lost.id))
  assert.ok(!next.report.includes(ids[1]))
})

function runner(feed, { previous, review, pull = false, denied, unavailable = false } = {}) {
  const env = {
    GITHUB_ACTIONS: 'true',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: 'example/fork',
    GITHUB_TOKEN: 'mock-github-key',
    GITHUB_SHA: 'main-commit',
  }
  const changes = []
  const artifacts = {}
  function file(text) {
    return text
      ? Response.json({ sha: 'existing', encoding: 'base64', content: Buffer.from(text).toString('base64') })
      : new Response(null, { status: 404 })
  }
  async function fetchImpl(url, options) {
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal)
    if (url === 'https://openrouter.ai/api/v1/models') {
      assert.equal(options.method, 'GET')
      assert.equal(options.headers, undefined)
      return unavailable ? new Response(null, { status: 503 }) : Response.json(feed)
    }
    const prefix = 'https://api.github.com/repos/example/fork'
    assert.ok(url.startsWith(prefix + '/'))
    assert.equal(options.headers.Authorization, 'Bearer ' + env.GITHUB_TOKEN)
    const path = url.slice(prefix.length)
    if (options.method === 'GET') {
      if (path === '/contents/router.json?ref=catalog') return file(previous)
      if (path === '/contents/docs/catalog-review.md?ref=automation/catalog-review') return file(review)
      if (path.startsWith('/pulls?state=open&base=main&head='))
        return Response.json(pull ? [{ number: 1 }] : [])
      assert.fail('Unexpected read ' + path)
    }
    changes.push({ path, body: JSON.parse(options.body) })
    if (path === denied) return new Response(null, { status: 403 })
    return Response.json({ sha: 'created' })
  }
  return {
    changes,
    artifacts,
    run: () =>
      maintain({
        env,
        fetchImpl,
        save: (name, text) => {
          artifacts[name] = text
        },
      }),
  }
}

test('bootstrap publishes only the backup on a separate root, unchanged data produces zero writes', async () => {
  const init = runner(sample())
  await init.run()
  const [tree, commit, branch] = init.changes
  assert.equal(init.changes.length, 3)
  assert.equal(tree.path, '/git/trees')
  assert.deepEqual(
    tree.body.tree.map((item) => item.path),
    ['router.json'],
  )
  const previous = tree.body.tree[0].content
  assert.deepEqual(Object.keys(JSON.parse(previous)), ['schema', 'date', 'models'])
  assert.doesNotMatch(previous, /score|mock-github-key|must-not-be-published/)
  assert.deepEqual(commit.body.parents, [])
  assert.equal(branch.body.ref, 'refs/heads/catalog')
  const silent = runner(sample(), { previous })
  await silent.run()
  assert.deepEqual(silent.changes, [])
  const changed = runner(sample(101), { previous })
  await changed.run()
  assert.equal(changed.changes.length, 1)
  assert.equal(changed.changes[0].body.branch, 'catalog')
  assert.equal(changed.changes[0].body.sha, 'existing')
})

test('one review branch and draft PR are reused; malformed data never reaches the catalog', async () => {
  const first = runner({})
  await assert.rejects(first.run(), /目录异常/)
  assert.deepEqual(
    first.changes.map((c) => c.path),
    ['/git/refs', '/contents/docs/catalog-review.md', '/pulls'],
  )
  assert.equal(first.changes[2].body.draft, true)
  const next = runner(sample(10), { review: first.artifacts['catalog-review.md'], pull: true })
  await assert.rejects(next.run(), /目录异常/)
  assert.deepEqual(next.changes, [])
  const feed = sample()
  feed.data.shift()
  const update = runner(feed, { review: first.artifacts['catalog-review.md'], pull: true })
  await update.run()
  assert.ok(update.changes.some((c) => c.body.branch === 'automation/catalog-review'))
  assert.ok(!update.changes.some((c) => c.path === '/pulls'))
})

test('restricted workflow permissions leave safe artifacts; temporary upstream outages never create PRs', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const feed = sample()
  feed.data.shift()
  const blocked = runner(feed, { denied: '/pulls' })
  await blocked.run()
  assert.match(warn.mock.calls[0].arguments[0], /compare\/main\.\.\.automation\/catalog-review/)
  assert.ok(blocked.artifacts['catalog-review.md'].includes(ids[0]))
  const protectedBranch = runner(sample(), { denied: '/git/refs' })
  await assert.rejects(protectedBranch.run(), /写入权限/)
  assert.doesNotMatch(protectedBranch.artifacts['router.json'], /score|must-not-be-published/)
  const down = runner(null, { unavailable: true })
  await assert.rejects(down.run(), /503/)
  assert.deepEqual(down.changes, [])
})
