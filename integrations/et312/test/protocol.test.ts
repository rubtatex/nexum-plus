import { describe, expect, it } from 'vitest';
import { checksum, encrypt, keyRequest, readRequest, takeReply, toKey, writeRequest } from '../src/protocol.ts';

describe('The messages of the ET-312', () => {
  it('are those of the documentation', () => {
    expect(readRequest(0x00fc)).toEqual([0x3c, 0x00, 0xfc, 0x38]);
    expect(writeRequest(0x4010, [0xfe])).toEqual([0x4d, 0x40, 0x10, 0xfe, 0x9b]);
    expect(writeRequest(0x4010, [0xfe, 0xff])).toEqual([0x5d, 0x40, 0x10, 0xfe, 0xff, 0xaa]);
    expect(writeRequest(0x4000, Array<number>(8).fill(0))[0]).toBe(0xbd);
    expect(keyRequest()).toEqual([0x2f, 0x00, 0x2f]);
    expect(checksum([0x21, 0xef])).toBe(0x10);
  });

  it('are combined with the key of the box', () => {
    expect(toKey(0xef)).toBe(0xba);
    expect([...encrypt([0x00, 0x3c], 0xba)]).toEqual([0xba, 0x86]);
  });

  it('are found in what is received, whole and correct', () => {
    const received = [0x99, 0x07, 0x22, 0x10];
    expect(takeReply(received)).toEqual([0x07]);
    expect(takeReply(received)).toBeUndefined();
    received.push(0x32, 0x06);
    expect(takeReply(received)).toEqual([0x22, 0x10, 0x32]);
    expect(takeReply(received)).toEqual([0x06]);
    expect(received).toEqual([]);
    expect(takeReply([0x22, 0x10, 0x33])).toBeUndefined();
  });

  it('are never valid when they repeat one byte, so that looking for the key is harmless', () => {
    const lengths = [[0x3c, 4], [0x2f, 3], ...[1, 2, 3, 4, 5, 6, 7, 8].map((count) => [0x3d + count * 16, count + 4])];
    for (const [first, length] of lengths as [number, number][]) {
      // Alone, or once followed by zeros.
      for (let count = 1; count <= length; count += 1) {
        const bytes = Array.from({ length }, (_, index) => (index < count ? first : 0));
        expect(checksum(bytes.slice(0, -1))).not.toBe(bytes.at(-1));
      }
    }
  });
});
