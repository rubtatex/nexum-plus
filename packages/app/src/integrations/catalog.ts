import type { StoreIntegration, StoreState, TopicState } from '@nexumplus/core/api-types';

export interface Catalog {
  /** What can be used: the community ones first, then those that come with the server. */
  present: StoreIntegration[];
  /** What the store can install. */
  available: StoreIntegration[];
}

export function splitCatalog(integrations: readonly StoreIntegration[]): Catalog {
  const present = integrations.filter(({ version }) => version !== null);
  return {
    present: [...present.filter(({ source }) => source !== 'official'), ...present.filter(({ source }) => source === 'official')],
    available: integrations.filter(({ version }) => version === null),
  };
}

export interface Offers {
  install: boolean;
  update: boolean;
  repair: boolean;
  /** The version to come back to. */
  goBack: string | undefined;
  remove: boolean;
  /** Files of a community integration whose id now belongs to an official one. */
  clean: boolean;
  /** Enabling it and adding devices. */
  use: boolean;
}

/** What can be done with an integration, by someone who may install or not. */
export function offersOf(integration: StoreIntegration, mayInstall: boolean): Offers {
  const { source, version, broken, updateAvailable, previousVersion } = integration;
  const isOfficial = source === 'official';
  const isPresent = version !== null;
  const mayChange = mayInstall && !isOfficial;
  return {
    install: mayChange && !isPresent,
    update: mayChange && isPresent && broken === null && updateAvailable,
    repair: mayChange && isPresent && broken !== null,
    goBack: mayChange && isPresent ? (previousVersion ?? undefined) : undefined,
    remove: mayChange && isPresent,
    clean: mayInstall && isOfficial && broken !== null,
    use: isPresent && (isOfficial || broken === null),
  };
}

export type IndexState = StoreState['index']['state'];

/** What the topic `store` says of the store itself. Undefined until its first values. */
export function readStatus(state: TopicState | undefined) {
  if (!state) return undefined;
  return {
    checking: state.checking === true,
    checkedAt: textOf(state.checkedAt),
    automatic: state.automaticCheck === true,
    rateLimitedUntil: textOf(state.rateLimitedUntil),
    index: state['index.state'] as IndexState,
    readAt: textOf(state['index.readAt']),
  };
}
export type StoreStatus = NonNullable<ReturnType<typeof readStatus>>;

/** The same, from an answer. */
export function statusOf({ index, checks }: StoreState): StoreStatus {
  const { running: checking, checkedAt, automatic, rateLimitedUntil } = checks;
  return { checking, checkedAt, automatic, rateLimitedUntil, index: index.state, readAt: index.readAt };
}

export interface Download {
  received: number;
  /** Unknown until GitHub has said what there is. */
  total: number | undefined;
}

/** The one download the server makes at a time. */
export function readDownload(state: TopicState | undefined): Download | undefined {
  const total = state?.['download.total'];
  const received = state?.['download.received'];
  if (typeof received !== 'number') return undefined;
  return { received, total: typeof total === 'number' && total > 0 ? total : undefined };
}

/** Changes when a version is installed, replaced, repaired or removed. Undefined until the topic has values. */
export function versionsMark(state: TopicState | undefined): string | undefined {
  if (!state) return undefined;
  return Object.entries(state)
    .filter(([key, value]) => value !== null && /^item\..+\.(version|broken)$/.test(key))
    .map(([key, value]) => `${key}=${String(value)}`)
    .sort()
    .join('\n');
}

const textOf = (value: unknown): string | null => (typeof value === 'string' ? value : null);
