import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

type Fields = Record<string, unknown>;
export type Sent = [name: string, fields: Fields];

export interface FakeOptions {
  /** 4 refuses nothing it knows; 3 refuses the handshake of version 4 the way the real one does. */
  version: 3 | 4;
  maxPingTime?: number;
  port?: number;
  /** Answers instead of the usual `Ok`. Undefined for the usual answer, null for none. */
  answer?: (name: string, fields: Fields) => Sent | null | undefined;
}

/** An Intiface that says what the specification says. It takes one client at a time. */
export async function startIntiface({ version, maxPingTime = 0, port = 0, answer }: FakeOptions) {
  const received: Sent[] = [];
  let devices: Fields[] = [];
  let client: WebSocket | undefined;
  let connections = 0;

  const send = (name: string, fields: Fields) => client?.send(JSON.stringify([{ [name]: fields }]));
  const listOf = (all: Fields[]) =>
    version === 3 ? all : Object.fromEntries(all.map((device) => [String(device.DeviceIndex), device]));

  const reply = (name: string, fields: Fields): Sent | null => {
    const own = answer?.(name, fields);
    if (own !== undefined) return own;
    if (name === 'RequestServerInfo') {
      if (version === 3 && fields.MessageVersion !== 3) {
        return ['Error', { Id: 0, ErrorMessage: 'Invalid message', ErrorCode: 3 }];
      }
      return [
        'ServerInfo',
        {
          ServerName: 'Fake',
          MaxPingTime: maxPingTime,
          ...(version === 3 ? { MessageVersion: 3 } : { ProtocolVersionMajor: 4, ProtocolVersionMinor: 0 }),
        },
      ];
    }
    if (name === 'RequestDeviceList') return ['DeviceList', { Devices: listOf(devices) }];
    if (name === 'Ping' && maxPingTime === 0) return ['Error', { ErrorMessage: 'No ping timer', ErrorCode: 2 }];
    return ['Ok', {}];
  };

  const server = new WebSocketServer({ port, host: '127.0.0.1' });
  await new Promise((resolve) => server.once('listening', resolve));
  server.on('connection', (socket) => {
    client = socket;
    connections += 1;
    socket.on('message', (data: Buffer) => {
      for (const message of JSON.parse(data.toString()) as Record<string, Fields>[]) {
        const [name, fields] = Object.entries(message)[0]!;
        const { Id, ...rest } = fields;
        received.push([name, rest]);
        const result = reply(name, rest);
        if (result) send(result[0], { Id, ...result[1] });
      }
    });
  });

  return {
    address: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`,
    port: (server.address() as AddressInfo).port,
    received,
    /** What was received under these names, in order. */
    named: (...names: string[]) => received.filter(([name]) => names.includes(name)),
    get connections() {
      return connections;
    },
    send,
    /** Replaces what is connected to it, and says so as this version does. */
    setDevices: (next: Fields[]) => {
      const gone = devices.filter((device) => !next.includes(device));
      const come = next.filter((device) => !devices.includes(device));
      devices = next;
      if (version === 4) send('DeviceList', { Id: 0, Devices: listOf(next) });
      for (const { DeviceIndex } of version === 3 ? gone : []) send('DeviceRemoved', { Id: 0, DeviceIndex });
      for (const device of version === 3 ? come : []) send('DeviceAdded', { Id: 0, ...device });
    },
    close: async () => {
      for (const socket of server.clients) socket.terminate();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
