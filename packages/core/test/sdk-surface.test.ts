import { SDK_API_VERSION } from '@nexumplus/sdk';
import { expect, it } from 'vitest';
import { describeSurface, readRecord, readVersion, withoutVersion } from '../../sdk/scripts/surface.mjs';

it('the SDK does not change without its version', { timeout: 60_000 }, () => {
  const [record, surface] = [readRecord(), describeSurface()];
  const advice = 'raise the version of packages/sdk, then run `npm run surface -w @nexumplus/sdk`: see its README';
  expect(withoutVersion(surface), advice).toBe(withoutVersion(record));
  expect(record.split('\n', 1)[0], advice).toBe(`@nexumplus/sdk ${readVersion()}`);
  // A server refuses another first number: the two must mean the same.
  expect(Number.parseInt(readVersion(), 10)).toBe(SDK_API_VERSION);
});
