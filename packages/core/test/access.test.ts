import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { Accounts } from '../src/access/accounts.ts';
import { hashPassword, verifyPassword } from '../src/access/passwords.ts';
import { PERMISSIONS } from '../src/access/permissions.ts';
import { RateLimiter } from '../src/access/rate-limiter.ts';
import { migrate, openSqliteStorage } from '../src/storage/sqlite.ts';
import { loadConfig } from '../src/config.ts';
import { cheapHash } from './helpers.ts';

describe('passwords', () => {
  it('verify only the right password', async () => {
    const hash = await hashPassword('s3cret password');
    expect(hash).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(await verifyPassword('s3cret password', hash)).toBe(true);
    expect(await verifyPassword('s3cret passworD', hash)).toBe(false);
  });

  it('are salted', async () => {
    expect(await cheapHash('same')).not.toBe(await cheapHash('same'));
  });

  it('match however the accent was typed', async () => {
    expect(await verifyPassword('e\u0301te\u0301', await cheapHash('\u00e9t\u00e9'))).toBe(true);
  });
});

describe('roles', () => {
  const storage = openSqliteStorage(':memory:');
  const roles = new Accounts({ storage }).listRoles();
  const permissionsOf = (id: string) => [...roles.find((role) => role.id === id)!.permissions].sort();

  it('are the three presets', () => {
    expect(roles.map((role) => role.id)).toEqual(['admin', 'controller', 'viewer']);
    expect(permissionsOf('admin')).toEqual([...PERMISSIONS].sort());
    expect(permissionsOf('controller')).toEqual([
      'automations.manage',
      'automations.start',
      'dashboards.edit',
      'devices.control',
      'devices.view',
      'safety.release',
      'safety.stop',
      'system.view',
    ]);
    expect(permissionsOf('viewer')).toEqual(['devices.view', 'safety.stop', 'system.view']);
  });

  it('ignore permissions this version does not know', () => {
    const accounts = new Accounts({
      storage: {
        ...storage,
        roles: {
          ...storage.roles,
          list: () => [{ id: 'x', name: 'X', permissions: ['safety.stop', 'from.the.future'], provided: false }],
        },
      },
    });
    expect([...accounts.listRoles()[0]!.permissions]).toEqual(['safety.stop']);
  });
});

describe('RateLimiter', () => {
  it('blocks after the limit, per key, until the window ends', () => {
    vi.useFakeTimers();
    const limiter = new RateLimiter({ limit: 2, windowMs: 1000 });
    expect([limiter.consume('a'), limiter.consume('a')]).toEqual([0, 0]);
    expect(limiter.consume('a')).toBe(1000);
    expect(limiter.consume('b')).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(limiter.consume('a')).toBe(0);
    vi.useRealTimers();
  });

  it('does not grow without bound', () => {
    const limiter = new RateLimiter({ limit: 1, windowMs: 1000, maxKeys: 2 });
    for (const key of ['a', 'b', 'c']) limiter.consume(key);
    expect(limiter.consume('a')).toBe(0); // forgotten to make room
    expect(limiter.consume('c')).toBeGreaterThan(0);
  });
});

describe('migrations', () => {
  const step = (version: number, sql: string) => ({ version, name: `step ${version}`, sql });

  it('apply once, in order, and undo a failed step entirely', () => {
    const db = new DatabaseSync(':memory:');
    const first = step(1, 'CREATE TABLE a (x)');
    migrate(db, [first]);
    migrate(db, [first]);
    expect(() => migrate(db, [first, step(2, 'CREATE TABLE b (x); CREATE TABLE a (x)')])).toThrow();
    migrate(db, [first, step(2, 'CREATE TABLE b (x)')]);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 2 });
    db.close();
  });

  it('refuse a database written by a newer release', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA user_version = 99');
    expect(() => migrate(db, [step(1, '')])).toThrow('newer release');
    db.close();
  });
});

describe('packages', () => {
  // The SDK has its own: it follows what integrations have to do, not the server.
  it('share one version number', async () => {
    const versions = await Promise.all(
      ['', 'packages/app/', 'packages/core/'].map(async (folder) => {
        const text = await readFile(new URL(`../../../${folder}package.json`, import.meta.url), 'utf8');
        return (JSON.parse(text) as { version: string }).version;
      }),
    );
    expect(new Set(versions).size).toBe(1);
  });
});

describe('configuration', () => {
  it('reads the extra host names, and refuses what is not a name', () => {
    expect(loadConfig({}).allowedHosts).toEqual([]);
    expect(loadConfig({ NEXUM_ALLOWED_HOSTS: 'Nexum.Home, box.lan  pi' }).allowedHosts).toEqual([
      'nexum.home',
      'box.lan',
      'pi',
    ]);
    expect(() => loadConfig({ NEXUM_ALLOWED_HOSTS: 'http://nexum.home' })).toThrow('NEXUM_ALLOWED_HOSTS');
    expect(() => loadConfig({ NEXUM_ALLOWED_HOSTS: 'nexum.home:8642' })).toThrow('NEXUM_ALLOWED_HOSTS');
  });
});
