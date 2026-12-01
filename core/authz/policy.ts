/** Pure authorization policy. No framework, storage, environment or HTTP dependencies. */
export const ROLES = ['admin', 'blog-editor', 'game-moderator', 'quiz-editor', 'member'] as const
export type Role = typeof ROLES[number]
export const PERMISSIONS = [
  'roles:manage', 'cms:access', 'article:manage', 'media:manage', 'media:delete',
  'room:update:any', 'room:delete:any', 'room:chat:moderate',
  'room:update:own', 'room:create:unlimited', 'game:version:advance', 'economy:unlimited-coins', 'quiz:manage',
] as const
export type Permission = typeof PERMISSIONS[number]
export type Actor = { id: string; roles: readonly Role[] }
export type OwnedResource = { ownerId: string }

const grants: Record<Role, readonly Permission[]> = {
  admin: PERMISSIONS,
  'blog-editor': ['cms:access', 'article:manage', 'media:manage', 'quiz:manage'],
  // Panel access so moderators can open /moderacao-chat without blog edit rights.
  'game-moderator': ['cms:access', 'room:update:any', 'room:delete:any', 'room:chat:moderate'],
  'quiz-editor': ['cms:access', 'quiz:manage'],
  // Owners may edit their own rooms but cannot delete them: only admins and moderators can.
  member: ['room:update:own'],
}

export function can(actor: Actor | null | undefined, permission: Permission, resource?: OwnedResource): boolean {
  if (!actor || !PERMISSIONS.includes(permission)) return false
  if (permission.endsWith(':own') && (!resource || resource.ownerId !== actor.id)) return false
  return actor.roles.some((role) => Object.hasOwn(grants, role) && grants[role].includes(permission))
}

export function canManageRoom(actor: Actor | null | undefined, action: 'update' | 'delete', ownerId: string) {
  if (action === 'delete') return can(actor, 'room:delete:any')
  return can(actor, 'room:update:any') || can(actor, 'room:update:own', { ownerId })
}