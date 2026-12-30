/** `Coyote — living room` becomes `coyote_living_room`. */
export function toDeviceId(name: string): string {
  return toReadableId(name, 'device');
}

export function toReadableId(name: string, fallback: string): string {
  const id = name
    .normalize('NFKD')
    .replace(/\p{Mark}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .slice(0, 48)
    .replace(/^_+|_+$/g, '');
  // A name in another alphabet leaves nothing readable.
  return id || fallback;
}

/** The first of `id`, `id_2`, `id_3`… that `isFree` accepts. */
export function firstFreeId(id: string, isFree: (candidate: string) => boolean): string {
  let candidate = id;
  for (let count = 2; !isFree(candidate); count += 1) candidate = `${id}_${count}`;
  return candidate;
}
