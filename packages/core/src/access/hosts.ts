import { isIP } from 'node:net';
import { hostname } from 'node:os';

const HOST_HEADER = /^[A-Za-z0-9.\-:[\]]+$/;
export const HOST_NAME = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

/**
 * The names this server answers to: an address a browser reached under any other name may belong to a
 * page that made that name point here (DNS rebinding), and such a page would be on the "same origin".
 */
export interface KnownHosts {
  /** The name a `Host` header designates, lower case and without port; undefined when it is unreadable. */
  nameOf(header: string | undefined): string | undefined;
  /** True for an IP address, this machine's own names, those given in the configuration, and the one held on the network. */
  accepts(name: string): boolean;
}

/**
 * `getNetworkName` gives the name the server answers for over mDNS, which may change. Only the one it holds: any other,
 * even `nexum-2.local`, may lead to another machine.
 */
export function createKnownHosts(extraNames: readonly string[] = [], getNetworkName: () => string | undefined = () => undefined): KnownHosts {
  const machine = hostname().toLowerCase();
  const names = new Set(['localhost', machine, `${machine}.local`, ...extraNames.map((name) => name.toLowerCase())]);
  return {
    nameOf: (header) => {
      if (!header || !HOST_HEADER.test(header)) return undefined;
      // Also lowers the case, drops the port and keeps the brackets of an IPv6 address.
      return URL.parse(`http://${header}`)?.hostname.replace(/\.$/, '') || undefined;
    },
    accepts: (name) => names.has(name) || name === getNetworkName() || isIP(name.replace(/^\[(.*)\]$/, '$1')) !== 0,
  };
}
