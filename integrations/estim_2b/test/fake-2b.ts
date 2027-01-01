import type { SerialPeer } from '@nexumplus/sdk/testing';
import { answerLines } from '@nexumplus/sdk/testing';

/**
 * Behaves as the protocol says: every command is answered with the whole status, values doubled. Like the
 * real one, it takes any number.
 */
export class Fake2b {
  battery = 612;
  a = 0;
  b = 0;
  c = 50;
  d = 50;
  mode = 0;
  power = 'L';
  joined = 0;
  /** Set it to answer something else, or undefined to stay silent. */
  answer: (line: string) => string | undefined = (line) => this.obey(line);

  readonly peer: SerialPeer = answerLines((line) => this.answer(line), { separator: '\r', ending: '\r\n' });

  get status(): string {
    const { battery, a, b, c, d, mode, power, joined } = this;
    return [battery, a * 2, b * 2, c * 2, d * 2, mode, power, joined, '2.106'].join(':');
  }

  obey(line: string): string {
    const value = Number(line.slice(1));
    switch (line[0]) {
      case 'A':
        this.a = value;
        break;
      case 'B':
        this.b = value;
        break;
      case 'C':
        this.c = value;
        break;
      case 'D':
        this.d = value;
        break;
      case 'M':
        this.mode = value;
        break;
      case 'K':
        this.a = this.b = 0;
        break;
      case 'H':
      case 'L':
        this.power = line;
        this.a = this.b = 0;
        break;
    }
    return this.status;
  }
}
