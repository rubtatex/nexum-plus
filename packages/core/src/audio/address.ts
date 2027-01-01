import { BlockList, isIPv4, isIPv6, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';

/** Where another machine reaches this server. `peer` tells which of its networks that machine is on. */
export function addressFor({ address, port }: AddressInfo, peer?: string, interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string {
  const host = isWildcard(address) ? chooseHost(peer, interfaces) : address;
  return `http://${isIPv6(host) ? `[${host}]` : host}:${port}`;
}

const isWildcard = (address: string) => address === '0.0.0.0' || address === '::';

function chooseHost(peer: string | undefined, interfaces: ReturnType<typeof networkInterfaces>): string {
  const own = Object.values(interfaces).flatMap((addresses) => addresses ?? []);
  if (peer !== undefined && (isIPv4(peer) || isIPv6(peer))) {
    const near = own.find(({ family, cidr }) => {
      const [network, prefix] = cidr?.split('/') ?? [];
      if (!network || (family === 'IPv4') !== isIPv4(peer)) return false;
      const block = new BlockList();
      const kind = family === 'IPv4' ? 'ipv4' : 'ipv6';
      block.addSubnet(network, Number(prefix), kind);
      return block.check(peer, kind);
    });
    if (near) return near.address;
  }
  return own.find(({ family, internal }) => family === 'IPv4' && !internal)?.address ?? '127.0.0.1';
}
