import type { Access, FieldAccess, PayloadRequest, Where } from 'payload'
import { can, type Actor } from '../../core/authz/policy.ts'
import { environmentActorRoles } from '../../core/authz/file-role-store.ts'

type CMSUser = { id: string | number; role?: string } | null | undefined

/** Maps the CMS `role` select (admin | editor | author | member) to shared roles. */
export function legacyCmsRoles(role: string | undefined): Actor['roles'] {
  if (role === 'admin') return ['admin']
  if (role === 'editor') return ['blog-editor']
  return ['member']
}

export function cmsActor(user: CMSUser): Actor | null {
  if (!user) return null
  return {
    id: String(user.id),
    roles: environmentActorRoles(
      { provider: 'cms', id: String(user.id) },
      legacyCmsRoles(user.role),
    ),
  }
}

type RequestCheck = ({ req }: { req: PayloadRequest }) => boolean

export const isAdmin: RequestCheck = ({ req }) =>
  can(cmsActor(req.user), 'roles:manage')
export const isReviewer: RequestCheck = ({ req }) =>
  can(cmsActor(req.user), 'article:manage')
export const isAuthor: RequestCheck = ({ req }) =>
  !isReviewer({ req }) && can(cmsActor(req.user), 'article:submit')
export const canCreateArticle: RequestCheck = ({ req }) =>
  isReviewer({ req }) || isAuthor({ req })

export const adminField: FieldAccess = ({ req }) => isAdmin({ req })
export const isReviewerField: FieldAccess = ({ req }) => isReviewer({ req })

export const canAccessCMS = ({ req }: { req: PayloadRequest }) =>
  can(cmsActor(req.user), 'cms:access')
export const manageMedia: Access = ({ req }) => can(cmsActor(req.user), 'media:manage')
export const deleteMedia: Access = ({ req }) => can(cmsActor(req.user), 'media:delete')

export const canReadArticle: Access = ({ req }) => {
  if (isReviewer({ req })) return true
  if (isAuthor({ req }) && req.user) {
    const where: Where = {
      or: [{ _status: { equals: 'published' } }, { owner: { equals: req.user.id } }],
    }
    return where
  }
  return { _status: { equals: 'published' } }
}

export const canReadArticleVersions: Access = ({ req }) => {
  if (isReviewer({ req })) return true
  if (isAuthor({ req }) && req.user) {
    return { 'version.owner': { equals: req.user.id } }
  }
  return false
}

// Aliases mantidos para compatibilidade com integrações existentes.
export const isEditor = isReviewer
export const publishedOrEditor = canReadArticle
