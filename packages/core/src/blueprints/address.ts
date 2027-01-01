import { ApiError } from '../api/errors.ts';
import { BLUEPRINT_LIMITS } from '../api/limits.ts';
import { parseCoordinates, toText, type Repository } from '../store/repository.ts';

/** Where a blueprint is on GitHub: nothing else is ever turned into an address. */
export type BlueprintPlace =
  /** `file`: the branch, tag or commit, then the path, as GitHub writes them one after the other. */
  | { kind: 'file'; repository: Repository; file: string[] }
  /** `anchor`: how the page of the gist names one of its files. */
  | { kind: 'gist'; id: string; anchor: string | null };

const USER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const GIST = /^[0-9a-f]{5,64}$/;
const ANCHOR = /^#file-[a-z0-9_-]{1,200}$/;

/** What someone copies from their browser: the page of a file, its raw form, or a gist. */
export function parsePlace(address: string): { place: BlueprintPlace; source: string } {
  const text = address.trim();
  const url = text.length <= BLUEPRINT_LIMITS.addressLength && /^https:\/\/[\x21-\x7e]+$/.test(text) && !text.includes('\\') ? URL.parse(text) : null;
  if (!url || url.username !== '' || url.password !== '' || url.port !== '' || url.search !== '') throw invalid();
  // `URL` would have resolved the dots of `/a/../b` without a word.
  const written = text.slice('https://'.length).split('#')[0]!.split('/').slice(1);
  const parts = written.map(decode);
  switch (url.hostname) {
    case 'github.com': {
      const [owner = '', name = '', blob, ...file] = parts;
      if (blob !== 'blob') throw invalid();
      return toFile(owner, name, file);
    }
    case 'raw.githubusercontent.com': {
      const [owner = '', name = '', ...file] = parts;
      return toFile(owner, name, file);
    }
    case 'gist.github.com': {
      const [user = '', id = '', ...rest] = parts;
      if (rest.length > 0 || !USER.test(user) || !GIST.test(id)) throw invalid();
      const { hash } = url;
      if (hash !== '' && !ANCHOR.test(hash)) throw invalid();
      return { place: { kind: 'gist', id, anchor: hash === '' ? null : hash.slice(1) }, source: `https://gist.github.com/${user}/${id}${hash}` };
    }
    default:
      throw new ApiError(400, 'address_not_github', 'Blueprints are only read from GitHub: github.com, raw.githubusercontent.com or gist.github.com', { path: '/address' });
  }
}

function toFile(owner: string, name: string, file: string[]): { place: BlueprintPlace; source: string } {
  const repository = parseCoordinates(`${owner}/${name}`);
  // A branch and a name at least.
  if (!repository || file.length < 2 || !file.every(isPlainName)) throw invalid();
  return { place: { kind: 'file', repository, file }, source: `https://github.com/${toText(repository)}/blob/${file.map(encodeURIComponent).join('/')}` };
}

// eslint-disable-next-line no-control-regex -- they are what is refused
const isPlainName = (part: string) => part !== '' && part !== '.' && part !== '..' && !/[/\\\x00-\x1f\x7f]/.test(part);

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw invalid();
  }
}

const invalid = () =>
  new ApiError(400, 'invalid_address', 'Give the address of a file, https://github.com/owner/name/blob/branch/file.yaml, or of a gist, https://gist.github.com/user/id', {
    path: '/address',
  });
