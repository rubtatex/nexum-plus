import type { HistorySettings } from '@nexumplus/core/api-types';

/** In days. */
export const KEPT_DAYS = [1, 7, 14, 30, 90, 180, 365] as const satisfies readonly HistorySettings['days'][];

/** What someone may erase. */
export type Erasing = 'everything' | 'before' | 'device';
