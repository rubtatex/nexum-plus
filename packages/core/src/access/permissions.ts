/**
 * Every permission known to the core. Code checks permissions, never role names: which role
 * holds which permission is data (`role_permissions` table).
 *
 * Adding one here also needs a migration that grants it to the preset roles; a test fails otherwise.
 */
export const PERMISSIONS = [
  'users.manage',
  'system.view',
  'system.manage',
  'system.update',
  'devices.view',
  'devices.control',
  'devices.configure',
  'integrations.manage',
  'integrations.install',
  'automations.manage',
  'automations.start',
  'dashboards.edit',
  'safety.stop',
  'safety.release',
  'history.view',
  'history.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * What an access token never gives, whatever it carries. The first three would be a way to everything else, for
 * good; the last, a way to remove its own traces. The routes that need them are refused to it.
 */
export const SESSION_PERMISSIONS: ReadonlySet<Permission> = new Set([
  'users.manage',
  'integrations.install',
  'system.update',
  'history.manage',
]);

/**
 * What an access token is for, chosen when it is made and for good: `api` for the REST API and the WebSocket, `mcp` for the
 * MCP endpoint. Each is refused where the other goes.
 */
export const TOKEN_KINDS = ['api', 'mcp'] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];

/** All an MCP token can hold: what the MCP tools ask for. Releasing the general stop is not among them. */
export const MCP_PERMISSIONS: ReadonlySet<Permission> = new Set([
  'devices.view',
  'devices.control',
  'safety.stop',
  'automations.start',
  'history.view',
]);

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}
