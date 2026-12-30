import type { StorePreview } from '@nexumplus/core/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { ApiError, createApiClient } from '../src/api/client.ts';
import { offersOf, readDownload, readStatus, splitCatalog, statusOf, versionsMark } from '../src/integrations/catalog.ts';
import { usePreviewFlow } from '../src/integrations/preview-flow.ts';
import de from '../src/locales/de.ts';
import en from '../src/locales/en.ts';
import fr from '../src/locales/fr.ts';
import { i18n } from '../src/plugins/i18n.ts';
import { useCatalogStore } from '../src/stores/catalog.ts';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeIntegration, fakePreview, fakeStore, installFakes, removeFakes, signIn } from './live-setup.ts';

describe('the list of integrations', () => {
  it('parts what is here from what can be installed, the community first', () => {
    const { present, available } = splitCatalog([
      fakeIntegration('virtual', { source: 'official', repository: null }),
      fakeIntegration('wave'),
      fakeIntegration('other', { version: null }),
    ]);
    expect(present.map(({ id }) => id)).toEqual(['wave', 'virtual']);
    expect(available.map(({ id }) => id)).toEqual(['other']);
  });

  it('offers nothing of the store to who may not install, nor on what comes with the server', () => {
    const wave = fakeIntegration('wave', { updateAvailable: true, previousVersion: '0.9.0' });
    const none = { install: false, update: false, repair: false, goBack: undefined, remove: false, clean: false, use: true };
    expect(offersOf(wave, true)).toEqual({ ...none, update: true, goBack: '0.9.0', remove: true });
    expect(offersOf(wave, false)).toEqual(none);
    expect(offersOf(fakeIntegration('virtual', { source: 'official' }), true)).toEqual(none);
    expect(offersOf(fakeIntegration('other', { version: null }), true)).toEqual({ ...none, install: true, use: false });
  });

  it('repairs what is broken, and only deletes files when the server has the integration itself', () => {
    const broken = { code: 'files_missing', message: '' };
    const community = offersOf(fakeIntegration('wave', { broken, updateAvailable: true }), true);
    expect(community).toMatchObject({ repair: true, update: false, remove: true, use: false });
    const official = offersOf(fakeIntegration('virtual', { source: 'official', broken: { ...broken, code: 'reserved_id' } }), true);
    expect(official).toMatchObject({ repair: false, clean: true, remove: false, use: true });
  });

  it('reads the same status from the topic and from an answer', () => {
    const time = '2026-01-01T00:00:00.000Z';
    const topic = { checking: false, checkedAt: time, automaticCheck: true, rateLimitedUntil: null, 'index.state': 'ok', 'index.readAt': time };
    expect(readStatus(topic)).toEqual(statusOf(fakeStore()));
    expect(readStatus(undefined)).toBeUndefined();
  });

  it('knows how far the download is, its size being unknown at first', () => {
    expect(readDownload({ 'download.received': null, 'download.total': null })).toBeUndefined();
    expect(readDownload({ 'download.received': 0, 'download.total': null })).toEqual({ received: 0, total: undefined });
    expect(readDownload({ 'download.received': 5, 'download.total': 10 })).toEqual({ received: 5, total: 10 });
  });

  it('notices versions, not what is only in the list', () => {
    const before = versionsMark({ 'item.a.version': '1.0.0', 'item.a.enabled': false });
    expect(versionsMark({ 'item.a.version': '1.0.0', 'item.a.enabled': true, 'item.b.version': null })).toBe(before);
    expect(versionsMark({ 'item.a.version': '2.0.0' })).not.toBe(before);
    // A repair may leave the number as it was.
    expect(versionsMark({ 'item.a.version': '1.0.0', 'item.a.broken': 'files_missing' })).not.toBe(before);
  });

  it('has words for every error of the store', () => {
    const codes = `invalid_repository invalid_request unknown_integration unknown_repository no_release no_archive several_archives
      repository_moved already_installed older_version other_repository official_integration store_busy operation_in_progress
      bad_archive too_large files_missing bad_manifest incompatible_sdk reserved_id id_mismatch version_mismatch digest_mismatch
      github_unreachable address_not_allowed rate_limited unknown_preview preview_mismatch store_changed device_not_allowed
      update_failed no_previous_version go_back_failed server_stopping token_not_allowed`.split(/\s+/);
    for (const { errors } of [en, fr, de]) expect(codes.filter((code) => !(code in errors))).toEqual([]);
  });
});

describe('a preview', () => {
  function setup() {
    const api = createApiClient();
    return {
      flow: usePreviewFlow(api),
      ask: vi.spyOn(api.store, 'preview').mockResolvedValue(fakePreview()),
      confirm: vi.spyOn(api.store, 'confirm').mockResolvedValue(fakeIntegration('wave')),
      forget: vi.spyOn(api.store, 'forget').mockResolvedValue(undefined),
    };
  }

  it('confirms the archive that was shown, and has nothing left to throw away', async () => {
    const { flow, confirm, forget } = setup();
    await flow.start({ id: 'wave' });
    expect(await flow.confirm()).toMatchObject({ id: 'wave' });
    expect(confirm).toHaveBeenCalledExactlyOnceWith('p1', { sha256: 'b'.repeat(64) });
    flow.leave();
    expect(forget).not.toHaveBeenCalled();
  });

  it('is thrown away when it is left', async () => {
    const { flow, forget } = setup();
    await flow.start({ id: 'wave' });
    flow.leave();
    flow.leave();
    expect(forget).toHaveBeenCalledExactlyOnceWith('p1');
  });

  it('is thrown away when it arrives after leaving, without getting in the way of the next one', async () => {
    const { flow, ask, forget } = setup();
    let answer: (value: StorePreview) => void = () => {};
    ask.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const first = flow.start({ id: 'wave' });
    flow.leave();
    await flow.start({ id: 'other' });
    answer(fakePreview({ id: 'late' }));
    await first;
    expect(forget).toHaveBeenCalledExactlyOnceWith('late');
    expect(flow.preview.value?.id).toBe('p1');
    expect(flow.isDownloading.value).toBe(false);
  });

  it('starts again after a failure, unless the same one can still be confirmed', async () => {
    const { flow, confirm, forget } = setup();
    await flow.start({ id: 'wave' });
    confirm.mockRejectedValueOnce(new ApiError(409, 'operation_in_progress', ''));
    expect(await flow.confirm()).toBeUndefined();
    expect(flow.preview.value).toBeDefined();
    expect(flow.error.value?.code).toBe('operation_in_progress');

    confirm.mockRejectedValueOnce(new ApiError(409, 'store_changed', ''));
    await flow.confirm();
    expect(flow.preview.value).toBeUndefined();
    expect(flow.error.value?.code).toBe('store_changed');
    expect(forget).toHaveBeenCalledOnce();
  });

  it('says when its time is over', async () => {
    const { flow } = setup();
    await flow.start({ id: 'wave' });
    flow.expire();
    expect(flow.preview.value).toBeUndefined();
    expect(flow.error.value?.code).toBe('unknown_preview');
  });
});

describe('the live store', () => {
  beforeEach(installFakes);
  afterEach(() => {
    i18n.global.locale.value = 'en';
    vi.restoreAllMocks();
    removeFakes();
  });

  function start(...permissions: Parameters<typeof signIn>) {
    const session = signIn(...permissions);
    const read = vi.spyOn(session.api.store, 'read').mockResolvedValue(fakeStore([fakeIntegration('wave')]));
    const texts = vi.spyOn(session.api.translations, 'read').mockResolvedValue({});
    const catalog = useCatalogStore();
    FakeSocket.last.open();
    const subscribed = () => FakeSocket.last.sent.filter(({ type }) => type === 'subscribe').map(({ topic }) => topic);
    return { session, read, texts, catalog, subscribed };
  }
  const snapshot = (state: Record<string, string | number>) => FakeSocket.last.receive({ type: 'snapshot', topic: 'store', state });
  const patch = (changes: Record<string, string | number>) => FakeSocket.last.receive({ type: 'patch', topic: 'store', changes, removed: [] });

  it('counts updates for the navigation without reading the list', async () => {
    const { catalog, read, subscribed } = start('integrations.manage');
    expect(subscribed()).toContain('store');
    snapshot({ updates: 2, revision: 'a' });
    await flushPromises();
    expect(catalog.updates).toBe(2);
    expect(read).not.toHaveBeenCalled();
  });

  it('asks nothing for who may not manage integrations, and forgets when the right is lost', async () => {
    const without = start('devices.view');
    expect(without.subscribed()).not.toContain('store');
    without.session.permissions = new Set(['integrations.manage']);
    await nextTick();
    expect(without.subscribed()).toContain('store');
    await without.catalog.load();
    expect(without.catalog.catalog.present).toHaveLength(1);
    without.session.permissions = new Set();
    await nextTick();
    expect(without.catalog.catalog.present).toEqual([]);
  });

  it('reads the list again when its revision changes, while a page shows it', async () => {
    const { catalog, read } = start('integrations.manage');
    snapshot({ revision: 'a' });
    const leave = catalog.follow();
    await flushPromises();
    expect(read).toHaveBeenCalledOnce();
    patch({ checking: 1 });
    await flushPromises();
    expect(read).toHaveBeenCalledOnce();
    patch({ revision: 'b' });
    await flushPromises();
    expect(read).toHaveBeenCalledTimes(2);
    leave();
    patch({ revision: 'c' });
    await flushPromises();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps the list when it cannot be read again', async () => {
    const { catalog, read } = start('integrations.manage');
    await catalog.load();
    read.mockRejectedValueOnce(new ApiError(0, 'unreachable', ''));
    await catalog.load();
    expect(catalog.error?.code).toBe('unreachable');
    expect(catalog.catalog.present).toHaveLength(1);
    await catalog.load();
    expect(catalog.error).toBeUndefined();
  });

  it('reads the texts of integrations again when a version changes', async () => {
    i18n.global.locale.value = 'fr';
    const { texts } = start('integrations.manage', 'devices.view');
    snapshot({ revision: 'a', 'item.wave.version': '1.0.0' });
    await flushPromises();
    texts.mockClear();
    patch({ revision: 'b', 'item.wave.enabled': 1 });
    await flushPromises();
    expect(texts).not.toHaveBeenCalled();
    patch({ revision: 'c', 'item.wave.version': '2.0.0' });
    await flushPromises();
    expect(texts).toHaveBeenCalledExactlyOnceWith('fr');
  });
});
