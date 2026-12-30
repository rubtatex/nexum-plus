import { answerLines, type SerialPeer } from '@nexumplus/sdk/testing';

export interface FakeComponentOptions {
  generation: 'legacy' | 'v1';
  type: string;
  /** Name to definition, as written on the wire. */
  attributes: Record<string, string>;
  values: Record<string, string>;
}

/** An invented component, which follows the protocol to the letter. */
export class FakeComponent {
  readonly options: FakeComponentOptions;
  readonly values: Map<string, string>;
  /** Every line received. */
  readonly received: string[] = [];
  isOn = true;
  /** Lines to ignore first, as a board that restarts does. */
  deafFor = 0;
  /** Gives another answer than the normal one, or none with null. */
  override: ((line: string) => string | null | undefined) | undefined;
  readonly #peer: SerialPeer;

  constructor(options: FakeComponentOptions) {
    this.options = options;
    this.values = new Map(Object.entries(options.values));
    this.#peer = answerLines((line) => this.#answer(line));
  }

  get peer(): SerialPeer {
    return this.#peer;
  }

  get sets(): string[] {
    return this.received.filter((line) => line.startsWith('set'));
  }

  #answer(line: string): string | undefined {
    if (!this.isOn) return undefined;
    if (this.deafFor > 0) {
      this.deafFor -= 1;
      return undefined;
    }
    this.received.push(line);
    const other = this.override?.(line);
    if (other !== undefined) return other ?? undefined;
    const { generation, type, attributes } = this.options;
    const isLegacy = generation === 'legacy';
    const ok = isLegacy ? 'ok' : 'status:ok';
    const join = (pairs: Iterable<[string, string]>) => [...pairs].map((pair) => pair.join(':')).join(',');
    if (line === 'clear') return `clear;;${ok}`;
    if (line === 'introduce') {
      return isLegacy ? `introduce;${type},1000,0` : `introduce;type:${type},fw:10200,protocol:10000;${ok}`;
    }
    if (line === 'attributes') return `attributes;${join(Object.entries(attributes))};${ok}`;
    if (line === 'status') return `status;${join(this.values)};${ok}`;
    const set = (isLegacy ? /^set-(\S+) (.*)$/ : /^set (\S+) (.*)$/).exec(line);
    const [, name = '', value = ''] = set ?? [];
    if (!set || !(name in attributes)) return `${line};;${isLegacy ? 'error,unknown' : 'status:error,reason:unknown'}`;
    if (!attributes[name]!.startsWith('wo')) this.values.set(name, value);
    return isLegacy ? `${line};${value};${ok}` : `${line};value:${value};${ok}`;
  }
}
