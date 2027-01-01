import type { ManagedUser } from '@nexumplus/core/api-types';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSetupStore } from '../src/stores/setup.ts';
import { signIn } from './live-setup.ts';

beforeEach(() => void setActivePinia(createPinia()));

const user = (id: string, createdAt: string): ManagedUser => ({
  id,
  username: id,
  displayName: id,
  role: 'admin',
  disabled: false,
  createdAt,
  restrictions: { devices: null, maxSensitivity: null, ceilings: [] },
  expiresAt: null,
  expired: false,
  manageable: true,
});
const FIRST = user('first', '2026-01-01T00:00:00.000Z');
const SECOND = user('second', '2026-02-01T00:00:00.000Z');

function start(current: ManagedUser) {
  const session = signIn('system.manage', 'users.manage');
  session.user = current;
  vi.spyOn(session.api.users, 'list').mockResolvedValue([SECOND, FIRST]);
  const read = vi.spyOn(session.api.setup, 'read');
  read.mockResolvedValue({ finished: false, sound: 'pending', settings: 'done', integrations: 'pending' });
  const update = vi.spyOn(session.api.setup, 'update');
  update.mockResolvedValue({ finished: true, sound: 'skipped', settings: 'done', integrations: 'skipped' });
  return { session, read, update, setup: useSetupStore() };
}

describe('guided setup', () => {
  it('is offered to the first account until nothing is pending', async () => {
    const { setup, update } = start(FIRST);
    expect(setup.isUnfinished).toBe(false);
    await setup.load();
    expect(setup.isUnfinished).toBe(true);
    await setup.skipAll();
    expect(update).toHaveBeenCalledWith({ sound: 'skipped', integrations: 'skipped' });
    expect(setup.isUnfinished).toBe(false);
  });

  it('is never offered to another administrator, nor asked about without the right', async () => {
    const { session, setup, read } = start(SECOND);
    await setup.load();
    expect(setup.isUnfinished).toBe(false);
    session.permissions = new Set(['system.view']);
    await setup.load();
    expect(read).toHaveBeenCalledOnce();
  });
});
