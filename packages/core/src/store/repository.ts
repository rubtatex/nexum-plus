import { ApiError } from '../api/errors.ts';

/** Where an integration lives on GitHub: nothing else is ever turned into an address. */
export interface Repository {
  owner: string;
  name: string;
}

/** Where Nexum+ itself lives, with the integrations that come with it. */
export const PROJECT_REPOSITORY: Repository = { owner: 'rubtatex', name: 'nexum-plus' };

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** `owner/name`, and nothing around it. */
export function parseCoordinates(text: string): Repository | undefined {
  const [owner = '', name = '', ...rest] = text.split('/');
  if (rest.length > 0 || !OWNER.test(owner) || !NAME.test(name)) return undefined;
  // The first two would lead to another address, and the third is a way to write the same repository twice.
  if (name === '.' || name === '..' || /\.git$/i.test(name)) return undefined;
  return { owner, name };
}

/** What someone types: `owner/name` or `https://github.com/owner/name`. */
export function parseAddress(text: string): Repository {
  const repository = parseCoordinates(text.replace(/^https:\/\/github\.com\//, ''));
  if (!repository) {
    throw new ApiError(400, 'invalid_repository', 'Give owner/name or https://github.com/owner/name', { path: '/repository' });
  }
  return repository;
}

export function toText({ owner, name }: Repository): string {
  return `${owner}/${name}`;
}

/** Where to report a bug. Null when `text` is not `owner/name`: it is never made into an address as it is. */
export function toIssuesUrl(text: string): string | null {
  const repository = parseCoordinates(text);
  return repository ? `https://github.com/${toText(repository)}/issues` : null;
}

/** GitHub does not tell upper case from lower case. */
export function isSameRepository(one: string, other: string): boolean {
  return one.toLowerCase() === other.toLowerCase();
}
