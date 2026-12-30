import type { Discovery, TopicState } from '@nexumplus/core/api-types';

export interface DiscoveredItem {
  id: string;
  source: string;
  name: string;
  status: Discovery['items'][number]['status'];
  claims: { integration: string; enabled: boolean }[];
}

export interface DiscoveryState {
  scanning: boolean;
  /** Sources that could not be scanned. */
  failed: string[];
  items: DiscoveredItem[];
}

/** Reads the flat topic `discovery`. */
export function parseDiscovery(state: TopicState | undefined): DiscoveryState {
  const result: DiscoveryState = { scanning: false, failed: [], items: [] };
  const items = new Map<string, DiscoveredItem>();
  for (const [key, value] of Object.entries(state ?? {})) {
    const [type, id = '', name, integration] = key.split('.');
    if (type === 'scanner') {
      if (value === 'scanning') result.scanning = true;
      else result.failed.push(id);
      continue;
    }
    if (type !== 'item') continue;
    let item = items.get(id);
    if (!item) items.set(id, (item = { id, source: '', name: '', status: 'new', claims: [] }));
    if (name === 'source') item.source = String(value);
    else if (name === 'name') item.name = String(value);
    else if (name === 'status') item.status = value as DiscoveredItem['status'];
    else if (name === 'claim' && integration) item.claims.push({ integration, enabled: value === true });
  }
  // Without a name it is being removed, or not complete yet.
  result.items = [...items.values()].filter(({ name }) => name !== '');
  return result;
}
