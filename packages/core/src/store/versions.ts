/**
 * Negative when `one` is older than `other`, by the rules of semver. Both must be valid (`isVersion`).
 */
export function compareVersions(one: string, other: string): number {
  const [mine, theirs] = [split(one), split(other)];
  for (let index = 0; index < 3; index += 1) {
    const difference = Number(mine.numbers[index]) - Number(theirs.numbers[index]);
    if (difference !== 0) return difference;
  }
  // Without a suffix it is the release itself, which comes after its trials.
  if (!mine.suffix || !theirs.suffix) return Number(!mine.suffix) - Number(!theirs.suffix);
  for (let index = 0; ; index += 1) {
    const [a, b] = [mine.suffix[index], theirs.suffix[index]];
    if (a === undefined || b === undefined) return Number(a !== undefined) - Number(b !== undefined);
    if (a === b) continue;
    const [isNumber, isOtherNumber] = [/^\d+$/.test(a), /^\d+$/.test(b)];
    if (isNumber && isOtherNumber && Number(a) !== Number(b)) return Number(a) - Number(b);
    if (isNumber !== isOtherNumber) return isNumber ? -1 : 1;
    return a < b ? -1 : 1;
  }
}

function split(version: string): { numbers: string[]; suffix: string[] | undefined } {
  const dash = version.indexOf('-');
  if (dash < 0) return { numbers: version.split('.'), suffix: undefined };
  return { numbers: version.slice(0, dash).split('.'), suffix: version.slice(dash + 1).split('.') };
}
