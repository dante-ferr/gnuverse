import type { CollectionAfterChangeHook, CollectionAfterDeleteHook } from 'payload'

async function triggerDeploy(req: Parameters<CollectionAfterChangeHook>[0]['req']) {
  if (req.context.skipSiteDeploy) return
  const hookUrl = process.env.SITE_DEPLOY_HOOK_URL?.trim()
  const githubToken = process.env.GITHUB_DEPLOY_TOKEN?.trim()
  if (!hookUrl && !githubToken) return

  try {
    if (hookUrl) {
      const response = await fetch(hookUrl, {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
      })
      if (!response.ok) throw new Error('Deploy hook rejeitado')
      req.payload.logger.info('GNUverse: publicação do site solicitada via deploy hook.')
      return
    }

    const repo = process.env.GITHUB_DEPLOY_REPO?.trim() || 'dante-ferr/gnuverse'
    const workflow = process.env.GITHUB_DEPLOY_WORKFLOW?.trim() || 'deploy-site.yml'
    const ref = process.env.GITHUB_DEPLOY_REF?.trim() || 'master'
    const dispatchUrl = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`
    const response = await fetch(dispatchUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${githubToken}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ ref }),
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) throw new Error(`GitHub Actions dispatch rejeitado (HTTP ${response.status})`)
    req.payload.logger.info(`GNUverse: publicação do site solicitada (${repo}/${workflow}@${ref}).`)
  } catch {
    // Não expor a URL/token secreto nem desfazer uma edição já salva.
    req.payload.logger.error('GNUverse: conteúdo salvo, mas deploy não solicitado. Confira o hook/token e publique manualmente no GitHub Actions.')
  }
}

export const deployAfterChange: CollectionAfterChangeHook = async ({ doc, previousDoc, req }) => {
  if (doc._status === 'published' || previousDoc?._status === 'published' ||
      doc.status === 'published' || previousDoc?.status === 'published') {
    await triggerDeploy(req)
  }
  return doc
}

export const deployAfterDelete: CollectionAfterDeleteHook = async ({ doc, req }) => {
  if (doc._status === 'published' || doc.status === 'published') await triggerDeploy(req)
  return doc
}
