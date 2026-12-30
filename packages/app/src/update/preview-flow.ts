import type { UpdatePreview, UpdatePreviewRequest, UpdateState } from '@nexumplus/core/api-types';
import type { ApiClient } from '../api/client.ts';
import { useTwoSteps } from '../composables/two-steps.ts';

/** `unreachable`: nobody knows whether the server heard. */
const KEEPS_PREVIEW: ReadonlySet<string> = new Set(['device_in_use', 'update_in_progress', 'store_busy', 'unreachable']);

/** The two steps of an update of the server. */
export const useUpdateFlow = (api: ApiClient) =>
  useTwoSteps<UpdatePreviewRequest, UpdatePreview, UpdateState>({
    ask: (wanted) => api.update.preview(wanted),
    confirm: ({ id, sha256 }) => api.update.confirm(id, { sha256 }),
    forget: (id) => api.update.forget(id),
    keepsPreview: KEEPS_PREVIEW,
  });
