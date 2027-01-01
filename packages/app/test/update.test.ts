import type { Permission, UpdateState } from '@nexumplus/core/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import { groupPermissions, TOKEN_PERMISSIONS } from '../src/access/permissions.ts';
import { ApiError, createApiClient } from '../src/api/client.ts';
import { hasUnloadWarning, useUnloadWarning } from '../src/composables/unload.ts';
import de from '../src/locales/de.ts';
import en from '../src/locales/en.ts';
import fr from '../src/locales/fr.ts';
import { usePageStore } from '../src/stores/page.ts';
import { useRestartStore } from '../src/stores/restart.ts';
import { useUpdateStore } from '../src/stores/update.ts';
import { isEditing, watchFields } from '../src/update/editing.ts';
import { page } from '../src/update/page.ts';
import { useUpdateFlow } from '../src/update/preview-flow.ts';
import { answerMark, readStatus, statusOf } from '../src/update/status.ts';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeAvailable, fakeOutcome, fakeUpdate, fakeUpdatePreview, installFakes, removeFakes, signIn, toUpdateState } from './live-setup.ts';

beforeEach(installFakes);
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  removeFakes();
});

const MAY: Permission[] = ['system.view', 'system.update'];
const TOPIC = 'system/update';
const snapshot = (state: UpdateState) => FakeSocket.last.receive({ type: 'snapshot', topic: TOPIC, state: toUpdateState(state) });

describe('what is said of an update', () => {
  it('is the same from the topic and from an answer', () => {
    const working = fakeUpdate({ available: fakeAvailable(), step: 'downloading', target: '0.2.0', download: { received: 5, total: 10 } });
    for (const state of [fakeUpdate(), working]) expect(readStatus(toUpdateState(state))).toEqual(statusOf(state));
    expect(readStatus(undefined)).toBeUndefined();
  });

  it('is asked again for what the topic only names, not for the progress', () => {
    const before = answerMark(toUpdateState(fakeUpdate()));
    expect(answerMark(toUpdateState(fakeUpdate({ step: 'downloading', download: { received: 1, total: 2 } })))).toBe(before);
    expect(answerMark(toUpdateState(fakeUpdate({ available: fakeAvailable() })))).not.toBe(before);
    expect(answerMark(toUpdateState(fakeUpdate({ outcome: fakeOutcome() })))).not.toBe(before);
  });

  it('has words for every error, in each language', () => {
    const codes = `not_managed update_in_progress store_busy device_in_use too_old not_later no_release installer_needed unsupported_architecture
      preview_mismatch no_previous_version incomplete_release bad_release bad_archive too_large digest_mismatch version_mismatch
      wrong_architecture not_runnable github_unreachable address_not_allowed rate_limited server_stopping disk_full unknown_preview
      invalid_version unknown_repository token_not_allowed forbidden`.split(/\s+/);
    for (const { errors } of [en, fr, de]) expect(codes.filter((code) => !(code in errors))).toEqual([]);
  });

  it('is a right of the system that no access token can have', () => {
    expect(groupPermissions().find(({ subject }) => subject === 'system')?.permissions).toEqual(['system.view', 'system.manage', 'system.update']);
    expect(TOKEN_PERMISSIONS.api).not.toContain('system.update');
  });
});

describe('the store of the update', () => {
  function start(...permissions: Permission[]) {
    const session = signIn(...permissions);
    const read = vi.spyOn(session.api.update, 'read').mockResolvedValue(fakeUpdate());
    const update = useUpdateStore();
    FakeSocket.last.open();
    const isFollowed = () => FakeSocket.last.sent.some(({ type, topic }) => type === 'subscribe' && topic === TOPIC);
    return { session, read, update, isFollowed };
  }

  it('marks a later version for who may install it, without reading anything', async () => {
    const { update, read, isFollowed } = start(...MAY);
    expect(isFollowed()).toBe(true);
    snapshot(fakeUpdate({ available: fakeAvailable() }));
    await flushPromises();
    expect(update.count).toBe(1);
    expect(read).not.toHaveBeenCalled();
  });

  it('says nothing to who only sees the system, until the page shows it', async () => {
    const { update, read, isFollowed } = start('system.view');
    expect(isFollowed()).toBe(false);
    const leave = update.follow();
    expect(isFollowed()).toBe(true);
    snapshot(fakeUpdate({ available: fakeAvailable(), outcome: fakeOutcome() }));
    await flushPromises();
    expect(read).toHaveBeenCalled();
    expect(update.count).toBe(0);
    expect(update.outcome).toBeUndefined();
    leave();
  });

  it('reads an outcome nobody has read, on any page, until it is', async () => {
    const { session, update, read } = start(...MAY);
    const state = fakeUpdate({ version: '0.2.0', outcome: fakeOutcome() });
    read.mockResolvedValue(state);
    snapshot(state);
    await flushPromises();
    expect(update.outcome).toMatchObject({ result: 'done', to: '0.2.0' });
    vi.spyOn(session.api.update, 'noteOutcomeRead').mockResolvedValue({ ...state, outcome: fakeOutcome({ read: true }) });
    await update.noteOutcomeRead();
    expect(update.outcome).toBeUndefined();
  });

  it('forgets an outcome that was read elsewhere', async () => {
    const { update, read } = start(...MAY);
    const state = fakeUpdate({ outcome: fakeOutcome() });
    read.mockResolvedValue(state);
    snapshot(state);
    await flushPromises();
    FakeSocket.last.receive({ type: 'patch', topic: TOPIC, changes: { 'outcome.read': true }, removed: [] });
    expect(update.outcome).toBeUndefined();
  });
});

describe('the preview of an update', () => {
  function setup() {
    const api = createApiClient();
    return {
      flow: useUpdateFlow(api),
      ask: vi.spyOn(api.update, 'preview').mockResolvedValue(fakeUpdatePreview()),
      confirm: vi.spyOn(api.update, 'confirm').mockResolvedValue(fakeUpdate({ step: 'restarting' })),
      forget: vi.spyOn(api.update, 'forget').mockResolvedValue(undefined),
    };
  }

  it('confirms the archive that was shown', async () => {
    const { flow, confirm, forget } = setup();
    await flow.start({ version: '0.2.0' });
    expect(await flow.confirm()).toMatchObject({ step: 'restarting' });
    expect(confirm).toHaveBeenCalledExactlyOnceWith('u1', { sha256: 'c'.repeat(64) });
    flow.leave();
    expect(forget).not.toHaveBeenCalled();
  });

  it('is kept while something stands in the way, and thrown away otherwise', async () => {
    const { flow, confirm, forget } = setup();
    await flow.start({ version: '0.2.0' });
    const blockers = [{ kind: 'device' as const, id: 'box', name: 'Box', reasons: ['playing' as const] }];
    confirm.mockRejectedValueOnce(new ApiError(409, 'device_in_use', '', { blockers }));
    expect(await flow.confirm()).toBeUndefined();
    expect(flow.error.value?.blockers).toEqual(blockers);
    expect(flow.preview.value).toBeDefined();
    confirm.mockRejectedValueOnce(new ApiError(409, 'preview_mismatch', ''));
    await flow.confirm();
    expect(flow.preview.value).toBeUndefined();
    expect(forget).toHaveBeenCalledOnce();
  });

  it('reads what an error adds', async () => {
    const error = { code: 'too_old', message: '', version: '0.2.0' };
    const api = createApiClient({ fetch: () => Promise.resolve(new Response(JSON.stringify({ error }), { status: 409 })) });
    await expect(api.update.preview({})).rejects.toMatchObject({ code: 'too_old', version: '0.2.0', blockers: [] });
  });
});

describe('the wait for the restart', () => {
  function start() {
    const session = signIn(...MAY);
    const read = vi.spyOn(session.api.update, 'read').mockResolvedValue(fakeUpdate({ step: 'restarting' }));
    const reload = vi.spyOn(page, 'reload').mockReturnValue(undefined);
    const store = usePageStore();
    const restart = useRestartStore();
    FakeSocket.last.open();
    FakeSocket.last.receive({ type: 'server', version: '0.1.0' });
    restart.begin({ from: '0.1.0', to: '0.2.0' });
    return { session, read, reload, restart, store };
  }
  async function comeBack(version: string): Promise<void> {
    await vi.advanceTimersByTimeAsync(2_000);
    FakeSocket.last.open();
    FakeSocket.last.receive({ type: 'server', version });
    await flushPromises();
  }

  it('goes on while the server has not left, and loads the page again once the new version answers', async () => {
    const { read, reload, restart } = start();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(restart.current).toEqual({ from: '0.1.0', to: '0.2.0' });
    FakeSocket.last.drop(1001);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(reload).not.toHaveBeenCalled();
    read.mockResolvedValue(fakeUpdate({ version: '0.2.0', settling: true }));
    await comeBack('0.2.0');
    expect(reload).toHaveBeenCalledOnce();
  });

  it('tries no more than once every two seconds, and no less', async () => {
    start();
    const before = FakeSocket.instances.length;
    FakeSocket.last.drop(1001);
    for (let second = 0; second < 60; second += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      if (FakeSocket.last.readyState !== WebSocket.CLOSED) FakeSocket.last.drop(1006);
    }
    const tries = FakeSocket.instances.length - before;
    expect(tries).toBeGreaterThanOrEqual(28);
    // The first tries of the connection itself come sooner.
    expect(tries).toBeLessThanOrEqual(36);
  });

  it('gives the page back when the former version is there again', async () => {
    const { read, reload, restart } = start();
    FakeSocket.last.drop(1001);
    read.mockResolvedValue(fakeUpdate({ outcome: fakeOutcome({ result: 'undone', reason: 'did_not_start', data: 'restored' }) }));
    await comeBack('0.1.0');
    expect(restart.current).toBeUndefined();
    expect(reload).not.toHaveBeenCalled();
  });

  it('leads to signing in when the session did not come back', async () => {
    const { session, reload } = start();
    vi.spyOn(session, 'refresh').mockImplementation(() => {
      session.status = 'signed-out';
      return Promise.resolve();
    });
    FakeSocket.last.drop(1001);
    await vi.advanceTimersByTimeAsync(2_000);
    FakeSocket.last.drop(4401);
    await flushPromises();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('keeps asking when the server left again while it was asked who this is', async () => {
    const { session, reload } = start();
    FakeSocket.last.drop(1001);
    session.status = 'unreachable';
    const refresh = vi.spyOn(session, 'refresh').mockImplementation(() => {
      session.status = 'signed-out';
      return Promise.resolve();
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(refresh).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('says when it takes too long, and still waits', async () => {
    const { read, reload, restart } = start();
    FakeSocket.last.drop(1001);
    await vi.advanceTimersByTimeAsync(178_000);
    expect(restart.isLate).toBe(false);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(restart.isLate).toBe(true);
    read.mockResolvedValue(fakeUpdate({ version: '0.2.0' }));
    await comeBack('0.2.0');
    expect(reload).toHaveBeenCalled();
  });
});

describe('a page of another version', () => {
  function start() {
    signIn();
    const reload = vi.spyOn(page, 'reload').mockReturnValue(undefined);
    const open = vi.spyOn(page, 'open').mockReturnValue(undefined);
    const store = usePageStore();
    FakeSocket.last.open();
    const hear = async (version: string) => {
      FakeSocket.last.receive({ type: 'server', version });
      await nextTick();
    };
    return { reload, open, store, hear };
  }

  it('is loaded again at once when nothing is being edited', async () => {
    const { reload, store, hear } = start();
    await hear('0.1.0');
    await hear('0.1.0');
    expect(reload).not.toHaveBeenCalled();
    await hear('0.2.0');
    expect(store.isOutdated).toBe(true);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('waits when something would be lost, and is right again if the former version comes back', async () => {
    const { reload, store, hear } = start();
    const isChanged = ref(true);
    const scope = effectScope();
    scope.run(() => useUnloadWarning(() => isChanged.value));
    await hear('0.1.0');
    await hear('0.2.0');
    expect(store.isOutdated).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    await hear('0.1.0');
    expect(store.isOutdated).toBe(false);
    scope.stop();
    expect(hasUnloadWarning()).toBe(false);
  });

  it('goes where the user was going when a file of it is gone', async () => {
    const { reload, open, store } = start();
    vi.spyOn(page, 'isReplaced').mockResolvedValue(true);
    void store.noteMissingFile();
    await store.noteMissingFile('/log');
    expect(open).toHaveBeenCalledExactlyOnceWith('/log');
    expect(reload).not.toHaveBeenCalled();
  });

  it('stays when the file is only out of reach', async () => {
    const { reload, open, store } = start();
    vi.spyOn(page, 'isReplaced').mockResolvedValue(false);
    await store.noteMissingFile('/log');
    expect([reload.mock.calls, open.mock.calls, store.isOutdated]).toEqual([[], [], false]);
  });

  it('knows itself by its entry script', async () => {
    const answer = (src: string) => vi.stubGlobal('fetch', () => Promise.resolve(new Response(`<head><script type="module" src="${src}"></script></head>`)));
    answer('/assets/index-b.js');
    expect(await page.isReplaced()).toBe(false);
    const own = document.head.appendChild(document.createElement('script'));
    own.type = 'module';
    own.setAttribute('src', '/assets/index-a.js');
    expect(await page.isReplaced()).toBe(true);
    answer('/assets/index-a.js');
    expect(await page.isReplaced()).toBe(false);
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    expect(await page.isReplaced()).toBe(false);
    own.remove();
  });
});

describe('what is being edited', () => {
  it('is an open dialog, or a field that no longer holds what it held', () => {
    watchFields();
    expect(isEditing()).toBe(false);
    const field = document.body.appendChild(document.createElement('input'));
    field.type = 'text';
    field.value = 'before';
    field.focus();
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(isEditing()).toBe(false);
    field.value = 'after';
    expect(isEditing()).toBe(true);
    field.value = 'before';
    expect(isEditing()).toBe(false);
    field.value = 'after';
    field.remove();
    expect(isEditing()).toBe(false);
    document.body.innerHTML = '<div class="v-overlay v-overlay--active v-dialog"></div>';
    expect(isEditing()).toBe(true);
  });
});
