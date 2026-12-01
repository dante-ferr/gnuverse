import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  deployAfterChange,
  deployAfterDelete,
  deployAfterTeamChange,
  deployAfterTeamDelete,
} from '../cms/src/hooks/deploy-site.ts'

test('publishing, editing, unpublishing and deleting quizzes request a static redeploy', async () => {
  const previous = process.env.SITE_DEPLOY_HOOK_URL
  const originalFetch = globalThis.fetch
  const events: string[] = []
  const args = (doc: object, previousDoc?: object) => ({
    doc,
    previousDoc,
    req: { context: {}, payload: { logger: { info() {}, error() {} } } },
  })
  try {
    process.env.SITE_DEPLOY_HOOK_URL = 'https://deploy.example.test/hook'
    globalThis.fetch = async (_url, options) => {
      events.push(options?.method ?? '')
      return new Response('ok')
    }
    await deployAfterChange(args({ status: 'draft' }) as never)
    assert.equal(events.length, 0)
    await deployAfterChange(args({ status: 'published' }) as never)
    await deployAfterChange(
      args({ status: 'published' }, { status: 'published' }) as never,
    )
    await deployAfterChange(
      args({ status: 'draft' }, { status: 'published' }) as never,
    )
    await deployAfterDelete(args({ status: 'published' }) as never)
    assert.deepEqual(events, ['POST', 'POST', 'POST', 'POST'])
    // Existing article publication must keep working.
    await deployAfterChange(args({ _status: 'published' }) as never)
    assert.equal(events.length, 5)
  } finally {
    globalThis.fetch = originalFetch
    if (previous === undefined) delete process.env.SITE_DEPLOY_HOOK_URL
    else process.env.SITE_DEPLOY_HOOK_URL = previous
  }
})

test('publishing requests GitHub Actions workflow_dispatch when GITHUB_DEPLOY_TOKEN is configured', async () => {
  const prevHook = process.env.SITE_DEPLOY_HOOK_URL
  const prevToken = process.env.GITHUB_DEPLOY_TOKEN
  const prevRepo = process.env.GITHUB_DEPLOY_REPO
  const prevWorkflow = process.env.GITHUB_DEPLOY_WORKFLOW
  const prevRef = process.env.GITHUB_DEPLOY_REF
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; method?: string; auth?: string; body?: string }> = []

  const args = (doc: object, context: Record<string, unknown> = {}) => ({
    doc,
    req: { context, payload: { logger: { info() {}, error() {} } } },
  })

  try {
    delete process.env.SITE_DEPLOY_HOOK_URL
    process.env.GITHUB_DEPLOY_TOKEN = 'ghp_test_token'
    process.env.GITHUB_DEPLOY_REPO = 'dante-ferr/gnuverse'
    process.env.GITHUB_DEPLOY_WORKFLOW = 'deploy-site.yml'
    process.env.GITHUB_DEPLOY_REF = 'master'
    globalThis.fetch = async (url, options) => {
      const headers = (options?.headers ?? {}) as Record<string, string>
      calls.push({
        url: String(url),
        method: options?.method,
        auth: headers.Authorization,
        body: typeof options?.body === 'string' ? options.body : undefined,
      })
      return new Response(null, { status: 204 })
    }

    await deployAfterChange(args({ _status: 'published' }, { skipSiteDeploy: true }) as never)
    assert.equal(calls.length, 0)

    await deployAfterChange(args({ _status: 'published' }) as never)
    assert.equal(calls.length, 1)
    assert.equal(
      calls[0]?.url,
      'https://api.github.com/repos/dante-ferr/gnuverse/actions/workflows/deploy-site.yml/dispatches',
    )
    assert.equal(calls[0]?.method, 'POST')
    assert.equal(calls[0]?.auth, 'Bearer ghp_test_token')
    assert.deepEqual(JSON.parse(calls[0]?.body ?? '{}'), { ref: 'master' })
  } finally {
    globalThis.fetch = originalFetch
    if (prevHook === undefined) delete process.env.SITE_DEPLOY_HOOK_URL
    else process.env.SITE_DEPLOY_HOOK_URL = prevHook
    if (prevToken === undefined) delete process.env.GITHUB_DEPLOY_TOKEN
    else process.env.GITHUB_DEPLOY_TOKEN = prevToken
    if (prevRepo === undefined) delete process.env.GITHUB_DEPLOY_REPO
    else process.env.GITHUB_DEPLOY_REPO = prevRepo
    if (prevWorkflow === undefined) delete process.env.GITHUB_DEPLOY_WORKFLOW
    else process.env.GITHUB_DEPLOY_WORKFLOW = prevWorkflow
    if (prevRef === undefined) delete process.env.GITHUB_DEPLOY_REF
    else process.env.GITHUB_DEPLOY_REF = prevRef
  }
})

test('team profile changes on /sobre/ trigger redeploy only when public fields change', async () => {
  const prevHook = process.env.SITE_DEPLOY_HOOK_URL
  const prevToken = process.env.GITHUB_DEPLOY_TOKEN
  const originalFetch = globalThis.fetch
  let dispatches = 0
  const args = (doc: object, previousDoc?: object) => ({
    doc,
    previousDoc,
    req: { context: {}, payload: { logger: { info() {}, error() {} } } },
  })

  try {
    delete process.env.GITHUB_DEPLOY_TOKEN
    process.env.SITE_DEPLOY_HOOK_URL = 'https://deploy.example.test/hook'
    globalThis.fetch = async () => {
      dispatches += 1
      return new Response('ok')
    }

    // Non-team user editing avatar does NOT trigger redeploy.
    await deployAfterTeamChange(
      args({ showOnAbout: false, avatar: 2 }, { showOnAbout: false, avatar: 1 }) as never,
    )
    assert.equal(dispatches, 0)

    // Team user toggling showOnAbout ON triggers redeploy.
    await deployAfterTeamChange(
      args({ showOnAbout: true, name: 'Dante' }, { showOnAbout: false, name: 'Dante' }) as never,
    )
    assert.equal(dispatches, 1)

    // Team user changing avatar or bio triggers redeploy.
    await deployAfterTeamChange(
      args({ showOnAbout: true, name: 'Dante', avatar: { id: 9 } }, { showOnAbout: true, name: 'Dante', avatar: 8 }) as never,
    )
    assert.equal(dispatches, 2)

    // Unrelated update (e.g. login / password) with identical public fields does NOT trigger redeploy.
    await deployAfterTeamChange(
      args({ showOnAbout: true, name: 'Dante', avatar: 9, aboutBio: 'hi' }, { showOnAbout: true, name: 'Dante', avatar: { id: 9 }, aboutBio: 'hi' }) as never,
    )
    assert.equal(dispatches, 2)

    // Deleting a team user triggers redeploy.
    await deployAfterTeamDelete(args({ showOnAbout: true }) as never)
    assert.equal(dispatches, 3)
  } finally {
    globalThis.fetch = originalFetch
    if (prevHook === undefined) delete process.env.SITE_DEPLOY_HOOK_URL
    else process.env.SITE_DEPLOY_HOOK_URL = prevHook
    if (prevToken === undefined) delete process.env.GITHUB_DEPLOY_TOKEN
    else process.env.GITHUB_DEPLOY_TOKEN = prevToken
  }
})
