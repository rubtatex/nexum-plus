import type { FakeSerialPort, SerialPeer } from '@nexumplus/sdk/testing';

const LENGTHS: Record<number, number> = { 0x3c: 4, 0x2f: 3 };
const sum = (bytes: readonly number[]) => bytes.reduce((total, byte) => (total + byte) % 256, 0);

/** A box as the documentation describes it, written apart from the code it tests. */
export class FakeBox {
  readonly memory = new Map<number, number>();
  knobs = { a: 0, b: 0 };
  /** What it gives when asked for a key. */
  nextKey = 0xef;
  isOn = true;
  /** Answers to lose, one after the other. */
  answersToLose = 0;
  /** Each request it understood, decrypted. */
  readonly requests: number[][] = [];
  #message: number[] = [];

  constructor() {
    this.powerCycle();
  }

  get key(): number {
    return this.memory.get(0x4213)!;
  }

  get levels(): [number, number] {
    return [this.#read(0x4064), this.#read(0x4065)];
  }

  get writes(): number[][] {
    return this.requests.filter(([first]) => (first! & 0x0f) === 0x0d);
  }

  powerCycle(): void {
    this.#message = [];
    const values: Record<number, number> = {
      0x00fc: 0x0c, 0x00fd: 1, 0x00fe: 6, 0x00ff: 0, 0x400f: 0, 0x407b: 0x76, 0x4086: 0x0f, 0x4087: 0xff,
      0x41f4: 1, 0x4203: 72, 0x4215: 0x01, 0x420d: 0x0f, 0x4213: 0,
    };
    this.memory.clear();
    for (const [address, value] of Object.entries(values)) this.memory.set(Number(address), value);
  }

  readonly peer: SerialPeer = (data, port) => {
    if (!this.isOn) return;
    for (const byte of data) this.#receive(byte ^ this.key, port);
  };

  #receive(byte: number, port: FakeSerialPort): void {
    if (this.#message.length === 0 && byte === 0) {
      this.#answer(port, [0x07]);
      return;
    }
    this.#message.push(byte);
    const [first = 0] = this.#message;
    const length = LENGTHS[first] ?? ((first & 0x0f) === 0x0d && first >= 0x4d && first <= 0xbd ? (first >> 4) + 1 : 1);
    if (this.#message.length < length) return;
    const message = this.#message;
    this.#message = [];
    if (length === 1 || sum(message.slice(0, -1)) !== message.at(-1)) return;
    this.requests.push(message);
    this.#execute(message, port);
  }

  #execute(message: number[], port: FakeSerialPort): void {
    const [first, high = 0, low = 0] = message;
    const address = high * 256 + low;
    if (first === 0x2f) {
      const swapped = ((high & 0x0f) << 4) | (high >> 4);
      this.#answer(port, [0x21, this.nextKey, (0x21 + this.nextKey) % 256]);
      this.memory.set(0x4213, swapped ^ this.nextKey ^ 0x55);
    } else if (first === 0x3c) {
      const value = this.#read(address);
      this.#answer(port, [0x22, value, (0x22 + value) % 256]);
    } else {
      message.slice(3, -1).forEach((value, index) => this.#write(address + index, value));
      this.#answer(port, [0x06]);
    }
  }

  get #hasKnobs(): boolean {
    return (this.memory.get(0x400f)! & 1) === 0;
  }

  #read(address: number): number {
    if (this.#hasKnobs) {
      if (address === 0x4064) return this.knobs.a;
      if (address === 0x4065) return this.knobs.b;
    }
    return this.memory.get(address) ?? 0;
  }

  #write(address: number, value: number): void {
    if (address === 0x400f && this.#hasKnobs && value & 1) {
      this.memory.set(0x4064, this.knobs.a).set(0x4065, this.knobs.b);
    }
    this.memory.set(address, value);
    if ((address === 0x4070 || address === 0x4071) && value === 0x06) {
      this.memory.set(0x41f4, this.memory.get(0x4078)! - 0x6b);
    }
  }

  #answer(port: FakeSerialPort, bytes: number[]): void {
    if (this.answersToLose > 0) this.answersToLose -= 1;
    else port.send(Uint8Array.from(bytes));
  }
}
