import {
  findPort,
  keepConnected,
  RequestQueue,
  SerialLines,
  toPortOptions,
  toPortReference,
  toUuid,
  type TransportError,
} from '@nexumplus/sdk';
import { answerLines, FakeSerial } from '@nexumplus/sdk/testing';
import { describe, expect, it, vi } from 'vitest';

const SETTINGS = { baudRate: 9600 };

describe('A Bluetooth uuid', () => {
  it('is always written the same way', () => {
    const battery = '0000180f-0000-1000-8000-00805f9b34fb';
    for (const uuid of ['180f', '180F', '0x180f', '0000180F', battery, battery.replaceAll('-', '')]) {
      expect(toUuid(uuid)).toBe(battery);
    }
    expect(toUuid('955A180b0FE2F5AAA09484B8D4F3E8AD')).toBe('955a180b-0fe2-f5aa-a094-84b8d4f3e8ad');
    expect(() => toUuid('battery')).toThrow(TypeError);
  });
});

describe('A saved port', () => {
  const ftdi = { path: 'COM3', vendorId: '0403', productId: '6001', serialNumber: 'A1' };
  const twin = { ...ftdi, path: 'COM4', serialNumber: 'B2' };
  const nameless = { path: 'COM5', vendorId: '1a86', productId: '7523' };

  it('is found again by its serial number, or by its model when there is only one', () => {
    expect(findPort([{ ...ftdi, path: 'COM9' }, twin], ftdi)?.path).toBe('COM9');
    expect(findPort([twin], ftdi)).toBeUndefined();
    expect(findPort([{ ...nameless, path: 'COM8' }], nameless)?.path).toBe('COM8');
    expect(findPort([{ ...nameless, path: 'COM8' }, { ...nameless, path: 'COM9' }], nameless)).toBeUndefined();
    expect(findPort([nameless, { ...nameless, path: 'COM9' }], nameless)?.path).toBe('COM5');
    // Not on USB: nothing but its path.
    expect(findPort([{ path: 'COM2' }], { path: 'COM1' })).toBeUndefined();
  });

  it('is offered while it is free', () => {
    const ports = [{ ...ftdi, manufacturer: 'FTDI', isFree: true }, { ...twin, isFree: false }];
    expect(toPortOptions(ports)).toEqual([{ value: 'COM3', label: 'COM3 – FTDI' }]);
    expect(toPortReference(ports[0]!)).toEqual(ftdi);
  });
});

describe('SerialLines', () => {
  async function open(answer: (line: string) => string | undefined) {
    const serial = new FakeSerial();
    const port = serial.plug({ path: 'COM3' }, answerLines(answer, { ending: '\r\n' }));
    const onLine = vi.fn();
    const connection = await serial.open('COM3', SETTINGS);
    return { serial, port, onLine, lines: new SerialLines(connection, { onLine, timeoutMs: 30 }) };
  }

  it('gives each request its reply, and the rest apart, however the bytes are cut', async () => {
    const { port, onLine, lines } = await open((line) => (line === 'silent' ? undefined : `ok ${line}`));
    expect(await Promise.all([lines.ask('a'), lines.ask('b')])).toEqual(['ok a', 'ok b']);
    port.send('hel');
    port.send('lo\r\nwor');
    port.send('ld\n');
    expect(onLine.mock.calls).toEqual([['hello'], ['world']]);

    await expect(lines.ask('silent')).rejects.toMatchObject({ code: 'timeout' });
    expect(await lines.ask('c')).toBe('ok c');
    const asked = lines.ask('silent', { isReply: (line) => line.startsWith('done') });
    await vi.waitFor(() => expect(port.written.at(-1)!.toString()).toBe('silent\n'), { interval: 1 });
    port.send('progress\ndone 1\n');
    expect(await asked).toBe('done 1');
    expect(onLine).toHaveBeenLastCalledWith('progress');
  });

  it('refuses everything once the port is gone', async () => {
    const { serial, lines } = await open(() => undefined);
    const asked = lines.ask('a', { timeoutMs: 1_000 });
    await Promise.resolve();
    serial.unplug('COM3');
    await expect(asked).rejects.toMatchObject({ code: 'closed' });
    await expect(lines.ask('b')).rejects.toMatchObject({ code: 'closed' });
  });
});

describe('RequestQueue', () => {
  it('goes on after a request that could not be sent', async () => {
    const queue = new RequestQueue<number>();
    await expect(queue.ask(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
    const asked = queue.ask(async () => void queue.receive(3));
    expect(await asked).toBe(3);
    expect(queue.receive(4)).toBe(false);
  });
});

describe('keepConnected', () => {
  it('tells why a link was lost, then opens it again', async () => {
    const serial = new FakeSerial();
    serial.plug({ path: 'COM3' });
    const controller = new AbortController();
    const onError = vi.fn();
    const connect = vi.fn(() => serial.open('COM3', SETTINGS));
    const ended = keepConnected({ signal: controller.signal, connect, onError, minDelayMs: 1 });
    await vi.waitFor(() => expect(serial.ports.get('COM3')?.isOpen).toBe(true));
    serial.unplug('COM3');
    await vi.waitFor(() => expect(connect.mock.calls.length).toBeGreaterThan(2));
    expect((onError.mock.calls as [TransportError][]).slice(0, 2).map(([{ code }]) => code)).toEqual([
      'closed',
      'port_not_found',
    ]);
    serial.plug({ path: 'COM3' });
    await vi.waitFor(() => expect(serial.ports.get('COM3')?.isOpen).toBe(true));
    controller.abort();
    await serial.ports.get('COM3')!.link!.close();
    await ended;
  });
});
