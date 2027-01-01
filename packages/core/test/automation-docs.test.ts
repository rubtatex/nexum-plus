import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readText } from '../src/automations/text.ts';

it('the examples of the documentation are right', () => {
  const page = readFileSync(join(import.meta.dirname, '../../../docs/architecture.md'), 'utf8');
  const examples = [...page.matchAll(/```yaml\r?\n([^]*?)```/g)].map(([, text]) => text!);
  expect(examples).toHaveLength(4);
  for (const example of examples) expect(readText(example).problems).toEqual([]);
});
