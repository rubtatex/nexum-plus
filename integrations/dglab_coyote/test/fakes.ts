import type { FakeBluetooth, FakePeripheral, FakePeripheralOptions } from '@nexumplus/sdk/testing';
import { V2 } from '../src/coyote-v2.ts';
import { V3 } from '../src/coyote-v3.ts';

/** A box as the documentation describes it, with what it does to its outputs. */
export interface FakeCoyote {
  peripheral: FakePeripheral;
  strengths: { a: number; b: number };
  /** False: it takes everything and says nothing. */
  answers: boolean;
  /** Someone turns a wheel. */
  turnWheel: (channel: 'a' | 'b', strength: number) => void;
}

const hex = (data: Uint8Array) => Buffer.from(data).toString('hex');

/** Everything written to it from now on, as hexadecimal; for the 2.0, with the end of the characteristic. */
export function record({ peripheral }: FakeCoyote): () => string[] {
  const from = peripheral.writes.length;
  return () =>
    peripheral.writes.slice(from).map(({ characteristic, data }) => {
      const short = characteristic.slice(4, 8);
      return characteristic.startsWith('955a') ? `${short} ${hex(data)}` : hex(data);
    });
}

export function addCoyote3(
  bluetooth: FakeBluetooth,
  options: Partial<FakePeripheralOptions> = {},
): FakeCoyote & { ceilings: number[] } {
  const peripheral = bluetooth.add({
    id: 'c0ffee000003',
    name: '47L121000',
    characteristics: [
      { service: V3.service, uuid: V3.write, write: 'both' },
      { service: V3.service, uuid: V3.notify, canNotify: true },
      { service: V3.batteryService, uuid: V3.battery, value: Uint8Array.of(80), canNotify: true },
    ],
    ...options,
  });
  const say = (sequence: number) => {
    const { a, b } = coyote.strengths;
    peripheral.notify(V3.service, V3.notify, Uint8Array.of(0xb1, sequence, a, b));
  };
  const coyote = {
    peripheral,
    strengths: { a: 0, b: 0 },
    answers: true,
    ceilings: [0, 0],
    turnWheel: (channel: 'a' | 'b', strength: number) => {
      coyote.strengths[channel] = strength;
      say(0);
    },
  };
  peripheral.onWrite = ({ data }) => {
    if (data[0] === 0xbf) coyote.ceilings = [data[1]!, data[2]!];
    if (data[0] !== 0xb0) return;
    const [, head = 0, a = 0, b = 0] = data;
    if ((head & 0b1100) === 0b1100) coyote.strengths.a = Math.min(a, coyote.ceilings[0]!);
    if ((head & 0b0011) === 0b0011) coyote.strengths.b = Math.min(b, coyote.ceilings[1]!);
    if (head >> 4 && coyote.answers) say(head >> 4);
  };
  return coyote;
}

export function addCoyote2(bluetooth: FakeBluetooth, options: Partial<FakePeripheralOptions> = {}): FakeCoyote {
  const peripheral = bluetooth.add({
    id: 'c0ffee000002',
    name: 'D-LAB ESTIM01',
    characteristics: [
      { service: V2.service, uuid: V2.strength, value: Uint8Array.of(0, 0, 0), write: 'with response', canNotify: true },
      { service: V2.service, uuid: V2.pulses.a, value: Uint8Array.of(0, 0, 0), write: 'with response' },
      { service: V2.service, uuid: V2.pulses.b, value: Uint8Array.of(0, 0, 0), write: 'with response' },
      { service: V2.service, uuid: V2.config, write: 'with response' },
      { service: V2.batteryService, uuid: V2.battery, value: Uint8Array.of(60), canNotify: true },
    ],
    ...options,
  });
  const keep = () => {
    const bits = ((coyote.strengths.a * 10) << 11) | (coyote.strengths.b * 10);
    const data = Uint8Array.of(bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff);
    peripheral.values.set(`${V2.service} ${V2.strength}`, data);
    return data;
  };
  const coyote: FakeCoyote = {
    peripheral,
    strengths: { a: 0, b: 0 },
    answers: true,
    turnWheel: (channel, strength) => {
      coyote.strengths[channel] = strength;
      peripheral.notify(V2.service, V2.strength, keep());
    },
  };
  peripheral.onWrite = ({ characteristic, data }) => {
    if (characteristic !== V2.strength) return;
    const bits = data.readUIntLE(0, 3);
    coyote.strengths = { a: (bits >> 11) / 10, b: (bits & 0x7ff) / 10 };
    keep();
  };
  return coyote;
}
