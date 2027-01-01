import type { AccessToken, Permission } from '@nexumplus/core/api-types';

export type Subject = 'devices' | 'safety' | 'integrations' | 'automation' | 'history' | 'system' | 'users';

/** Every permission, in the order they are shown. One missing here does not compile. */
const SUBJECTS: Record<Permission, Subject> = {
  'devices.view': 'devices',
  'devices.control': 'devices',
  'devices.configure': 'devices',
  'safety.stop': 'safety',
  'safety.release': 'safety',
  'integrations.manage': 'integrations',
  'integrations.install': 'integrations',
  'automations.manage': 'automation',
  'automations.start': 'automation',
  'dashboards.edit': 'automation',
  'history.view': 'history',
  'history.manage': 'history',
  'system.view': 'system',
  'system.manage': 'system',
  'system.update': 'system',
  'users.manage': 'users',
};

const PERMISSIONS = Object.keys(SUBJECTS) as Permission[];

/** What an access token can never be given, whatever its owner holds. */
const SESSION_PERMISSIONS: readonly Permission[] = ['users.manage', 'integrations.install', 'system.update', 'history.manage'];

export type TokenKind = AccessToken['kind'];

export const TOKEN_KINDS: readonly TokenKind[] = ['api', 'mcp'];

/** What each kind of token can hold. For `mcp`, what the MCP tools use. */
export const TOKEN_PERMISSIONS: Readonly<Record<TokenKind, readonly Permission[]>> = {
  api: PERMISSIONS.filter((permission) => !SESSION_PERMISSIONS.includes(permission)),
  mcp: ['devices.view', 'devices.control', 'safety.stop', 'automations.start', 'history.view'],
};

export interface PermissionGroup {
  subject: Subject;
  permissions: Permission[];
}

/** Gathers permissions by subject. A subject with none is left out. */
export function groupPermissions(permissions: readonly Permission[] = PERMISSIONS): PermissionGroup[] {
  const groups = new Map<Subject, Permission[]>();
  for (const permission of PERMISSIONS) {
    if (!permissions.includes(permission)) continue;
    const subject = SUBJECTS[permission];
    groups.set(subject, [...(groups.get(subject) ?? []), permission]);
  }
  return [...groups].map(([subject, members]) => ({ subject, permissions: members }));
}
