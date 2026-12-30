import type { AccessToken, LogLine, ManagedUser } from '@nexumplus/core/api-types';
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import type { LogFilter } from '../history/filters.ts';
import { useAutomationsStore } from '../stores/automations.ts';
import { useDevicesStore } from '../stores/devices.ts';
import { useSessionStore } from '../stores/session.ts';
import { useLineText } from './line-text.ts';

export interface Choice {
  value: string;
  title: string;
}

/**
 * What the log can be narrowed to: what exists and may be listed by whoever reads, and what the lines read so far name,
 * which may be gone.
 */
export function useLogChoices(filter: () => LogFilter, lines: () => readonly LogLine[]) {
  const session = useSessionStore();
  const devices = useDevicesStore();
  const automations = useAutomationsStore();
  const { nameOf } = useLineText();

  if (session.can('devices.view')) onScopeDispose(automations.follow());

  const users = shallowRef<ManagedUser[]>([]);
  const tokens = shallowRef<AccessToken[]>([]);
  /** Lists that are not there leave what the lines name. */
  async function read<T>(request: Promise<T>): Promise<T | undefined> {
    try {
      return await request;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return undefined;
    }
  }
  if (session.can('users.manage')) void read(session.api.users.list()).then((found) => (users.value = found ?? []));

  let requests = 0;
  watch(
    () => filter().account,
    async (account) => {
      const request = (requests += 1);
      const isOwn = account === undefined || account === session.user?.id;
      if (!isOwn && !session.can('users.manage')) tokens.value = [];
      else {
        const found = await read(isOwn ? session.api.tokens.list() : session.api.users.tokens(account));
        if (request === requests) tokens.value = found ?? [];
      }
    },
    { immediate: true },
  );

  /** Names met in the lines. They stay when the lines go, so that a choice keeps its name. */
  type Subject = 'device' | 'account' | 'token' | 'automation' | 'capability';
  const met = ref<Record<Subject, Record<string, string>>>({ device: {}, account: {}, token: {}, automation: {}, capability: {} });
  watch(
    lines,
    (all) => {
      const note = (subject: Subject, id: string | null, name: string | null) => {
        if (id !== null && name !== null) met.value[subject][id] ??= name;
      };
      for (const line of all) {
        note('device', line.deviceId, line.deviceName);
        note('account', line.accountId, line.accountName);
        note('token', line.tokenId, line.tokenName);
        note('automation', line.automationId, line.automationName);
        if (line.deviceId !== null && line.capability !== null) note('capability', `${line.deviceId}.${line.capability}`, line.capabilityName);
      }
    },
    { immediate: true },
  );

  function gather(known: readonly Choice[], others: Record<string, string>, chosen: string | undefined): Choice[] {
    const names = new Map(known.map(({ value, title }) => [value, title]));
    for (const [id, name] of Object.entries(others)) if (!names.has(id)) names.set(id, name);
    if (chosen !== undefined && !names.has(chosen)) names.set(chosen, chosen);
    return [...names].map(([value, title]) => ({ value, title }));
  }

  return {
    devices: computed(() => gather([...(devices.summaries?.values() ?? [])].map(({ id, name }) => ({ value: id, title: name })), met.value.device, filter().device)),
    capabilities: computed(() => {
      const { device, capability } = filter();
      if (device === undefined) return [];
      const known = devices.descriptions.get(device)?.capabilities ?? [];
      const prefix = `${device}.`;
      const others = Object.entries(met.value.capability).flatMap(([key, name]) => (key.startsWith(prefix) ? [[key.slice(prefix.length), name]] : []));
      return gather(known.map(({ key }) => ({ value: key, title: nameOf(device, key) })), Object.fromEntries(others) as Record<string, string>, capability);
    }),
    accounts: computed(() => {
      const known = users.value.map(({ id, displayName }) => ({ value: id, title: displayName }));
      const { user } = session;
      return gather(known.length > 0 || !user ? known : [{ value: user.id, title: user.displayName }], met.value.account, filter().account);
    }),
    tokens: computed(() => gather(tokens.value.map(({ id, name }) => ({ value: id, title: name })), filter().account === undefined ? met.value.token : {}, filter().token)),
    automations: computed(() => gather((automations.list ?? []).map(({ id, name }) => ({ value: id, title: name })), met.value.automation, filter().automation)),
  };
}
