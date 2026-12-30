import type { StoreIntegration, StorePreview, StorePreviewRequest } from '@nexumplus/core/api-types';
import type { ApiClient } from '../api/client.ts';
import { useTwoSteps } from '../composables/two-steps.ts';

const KEEPS_PREVIEW: ReadonlySet<string> = new Set(['operation_in_progress', 'device_not_allowed']);

/** The two steps of the store. */
export const usePreviewFlow = (api: ApiClient) =>
  useTwoSteps<StorePreviewRequest, StorePreview, StoreIntegration>({
    ask: (wanted) => api.store.preview(wanted),
    confirm: ({ id, sha256 }) => api.store.confirm(id, { sha256 }),
    forget: (id) => api.store.forget(id),
    keepsPreview: KEEPS_PREVIEW,
  });
