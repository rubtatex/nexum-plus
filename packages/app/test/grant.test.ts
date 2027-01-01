import { describe, expect, it } from 'vitest';
import {
  grantFieldOf,
  newCeiling,
  sensitivityChoices,
  toGrantChanges,
  toGrantForm,
  type Grant,
} from '../src/access/grant.ts';
import { groupPermissions, TOKEN_PERMISSIONS } from '../src/access/permissions.ts';
import de from '../src/locales/de.ts';
import en from '../src/locales/en.ts';
import fr from '../src/locales/fr.ts';

const LIVE = { device: 'box', capability: 'channel_a', max: 30, dormant: false };
const DORMANT = { device: 'gone', capability: 'level', max: 20, dormant: true };
const GRANT: Grant = {
  restrictions: { devices: ['box', 'toy'], maxSensitivity: 'low', ceilings: [LIVE, DORMANT] },
  // With seconds, which the field of the form cannot show.
  expiresAt: '2100-06-01T10:20:30.000Z',
};
const FREE: Grant = { restrictions: { devices: null, maxSensitivity: null, ceilings: [] }, expiresAt: null };

describe('the section "Access" of a form', () => {
  it('asks for nothing when nothing was touched', () => {
    expect(toGrantChanges(toGrantForm(GRANT), GRANT)).toEqual({});
    expect(toGrantChanges(toGrantForm(FREE), FREE)).toEqual({});
    const reordered = toGrantForm(GRANT);
    reordered.devices.reverse();
    expect(toGrantChanges(reordered, GRANT)).toEqual({});
  });

  it('asks only for the fields that changed, each as a whole', () => {
    const form = toGrantForm(GRANT);
    form.devices = ['toy'];
    expect(toGrantChanges(form, GRANT)).toEqual({ restrictions: { devices: ['toy'] } });
    form.scope = 'all';
    form.maxSensitivity = null;
    expect(toGrantChanges(form, GRANT)).toEqual({ restrictions: { devices: null, maxSensitivity: null } });
  });

  it('tells no device from every device', () => {
    const form = toGrantForm(FREE);
    form.scope = 'chosen';
    expect(toGrantChanges(form, FREE)).toEqual({ restrictions: { devices: [] } });
  });

  it('sends a dormant ceiling back as it came when another one changes', () => {
    const form = toGrantForm(GRANT);
    form.ceilings[0]!.max = '25';
    form.ceilings.push({ ...newCeiling(), device: 'box', capability: 'channel_b', max: '40' });
    expect(toGrantChanges(form, GRANT).restrictions).toEqual({
      ceilings: [
        { device: 'box', capability: 'channel_a', max: 25 },
        DORMANT,
        { device: 'box', capability: 'channel_b', max: 40 },
      ],
    });
  });

  it('lowers or forgets a dormant ceiling', () => {
    const form = toGrantForm(GRANT);
    form.ceilings[1]!.max = '10';
    expect(toGrantChanges(form, GRANT).restrictions?.ceilings?.[1]).toEqual({
      device: 'gone',
      capability: 'level',
      max: 10,
    });
    form.ceilings.pop();
    expect(toGrantChanges(form, GRANT).restrictions?.ceilings).toEqual([LIVE]);
  });

  it('sets and removes an expiry, given in local time', () => {
    const form = toGrantForm(FREE);
    form.expires = true;
    form.expiresAt = '2100-01-02T03:04';
    expect(toGrantChanges(form, FREE)).toEqual({ expiresAt: new Date(2100, 0, 2, 3, 4).toISOString() });
    const other = toGrantForm(GRANT);
    other.expires = false;
    expect(toGrantChanges(other, GRANT)).toEqual({ expiresAt: null });
  });

  it('puts what the server refuses where it belongs', () => {
    const isKnown = (id: string) => id !== 'gone';
    expect(grantFieldOf('expiry_in_past', {}, isKnown)).toBe('expiry');
    expect(grantFieldOf('limit_out_of_range', {}, isKnown)).toBe('ceilings');
    expect(grantFieldOf('unknown_device', { restrictions: { devices: ['gone'] } }, isKnown)).toBe('devices');
    expect(grantFieldOf('unknown_device', { restrictions: { devices: ['box'] } }, isKnown)).toBe('ceilings');
    expect(grantFieldOf('unknown_device', { restrictions: { ceilings: [] } }, isKnown)).toBe('ceilings');
    expect(grantFieldOf('exceeds_own_rights', {}, isKnown)).toBeUndefined();
    expect(grantFieldOf(undefined, {}, isKnown)).toBeUndefined();
  });

  it('offers no sensitivity beyond the one the caller has', () => {
    expect(sensitivityChoices(null, null)).toEqual([null, 'high', 'low', 'none']);
    expect(sensitivityChoices('low', 'low')).toEqual(['low', 'none']);
    // Kept in view, for an account that already has it.
    expect(sensitivityChoices('low', 'high')).toEqual(['high', 'low', 'none']);
    expect(sensitivityChoices(null, 'critical')).toEqual([null, 'critical', 'high', 'low', 'none']);
  });
});

describe('permissions', () => {
  it('are gathered by subject, each one once', () => {
    const groups = groupPermissions();
    expect(groups.map(({ subject }) => subject)).toEqual([
      'devices',
      'safety',
      'integrations',
      'automation',
      'history',
      'system',
      'users',
    ]);
    const all = groups.flatMap(({ permissions }) => permissions);
    expect(new Set(all).size).toBe(all.length);
    expect(groups[1]?.permissions).toEqual(['safety.stop', 'safety.release']);
  });

  it('leave out the accounts for a token, and the subjects left empty', () => {
    expect(groupPermissions(TOKEN_PERMISSIONS.api).map(({ subject }) => subject)).not.toContain('users');
    expect(groupPermissions(['system.view'])).toEqual([{ subject: 'system', permissions: ['system.view'] }]);
  });

  it.each([
    ['en', en],
    ['fr', fr],
    ['de', de],
  ])('have a name in %s', (_language, { permissions }) => {
    const names = permissions as unknown as Record<string, Record<string, string>>;
    for (const permission of groupPermissions().flatMap((group) => group.permissions)) {
      const [subject = '', verb = ''] = permission.split('.');
      expect(names[subject]?.[verb], permission).toBeTruthy();
    }
  });
});

/** What the server may answer about rights, accounts, roles and tokens. */
const CODES = [
  'account_expired',
  'api_token_not_for_mcp',
  'device_not_allowed',
  'exceeds_own_rights',
  'expiry_in_past',
  'forbidden',
  'invalid_token',
  'last_administrator',
  'limit_out_of_range',
  'mcp_token_only',
  'not_limitable',
  'permission_not_for_mcp',
  'permissions_required',
  'provided_role',
  'role_in_use',
  'role_name_taken',
  'role_not_found',
  'sensitivity_too_high',
  'token_expired',
  'token_not_allowed',
  'token_not_found',
  'too_many_tokens',
  'unknown_capability',
  'unknown_device',
  'unknown_role',
  'username_taken',
];

describe('error codes', () => {
  it.each([
    ['en', en],
    ['fr', fr],
    ['de', de],
  ])('all have a text in %s', (_language, { errors }) => {
    expect(CODES.filter((code) => !(code in errors))).toEqual([]);
  });
});
