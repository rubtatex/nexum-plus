import type { DiscoveredItem, DiscoveryProperty, IntegrationManifest } from '@nexumplus/sdk';

/** Whether an integration claims an item, according to its manifest alone. */
export function claims({ discovery = [] }: IntegrationManifest, item: DiscoveredItem): boolean {
  return discovery.some(
    ({ source, properties }) =>
      source === item.source &&
      Object.entries(properties).every(([name, expected]) => {
        const actual = Object.hasOwn(item.properties, name) ? item.properties[name] : undefined;
        return actual !== undefined && matches(expected, actual);
      }),
  );
}

function matches(expected: string | number | boolean, actual: DiscoveryProperty): boolean {
  if (Array.isArray(actual)) return actual.some((element) => matches(expected, element));
  if (typeof expected !== 'string' || typeof actual !== 'string') return expected === actual;
  return matchesText(expected.toLowerCase(), actual.toLowerCase());
}

/**
 * `*` stands for any characters. Not turned into a regular expression: names come from anyone in
 * Bluetooth range, and several `*` could then take very long.
 */
function matchesText(pattern: string, text: string): boolean {
  const [first = '', ...rest] = pattern.split('*');
  const last = rest.pop();
  if (last === undefined) return text === pattern;
  if (!text.startsWith(first)) return false;
  let position = first.length;
  for (const part of rest) {
    const index = text.indexOf(part, position);
    if (index < 0) return false;
    position = index + part.length;
  }
  return text.length - last.length >= position && text.endsWith(last);
}
