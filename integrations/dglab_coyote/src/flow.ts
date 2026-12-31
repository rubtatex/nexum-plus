import type { ConfigFlow, DiscoveredItem, FlowContext, FlowResult, FormValues } from '@nexumplus/sdk';
import { guess, modelOf, recognise, toLink } from './generations.ts';

const SCAN_MS = 6_000;

/** Which Coyote, unless one was discovered, then whether it really is one. */
export class CoyoteFlow implements ConfigFlow {
  readonly #context: FlowContext;

  constructor(context: FlowContext) {
    this.#context = context;
  }

  start(): FlowResult | Promise<FlowResult> {
    const { discovered } = this.#context;
    if (!discovered) return this.#search();
    return { type: 'form', step: 'connect', title: `Connect the ${describe(discovered)}`, fields: [] };
  }

  submit(step: string, values: FormValues): Promise<FlowResult> {
    if (step === 'search') return this.#search();
    return this.#connect(step === 'connect' ? this.#context.discovered!.key : String(values.device));
  }

  async #search(): Promise<FlowResult> {
    const found = await this.#context.discover(SCAN_MS);
    if (found.length === 0) {
      return {
        type: 'form',
        step: 'search',
        title: 'Turn on the Coyote',
        fields: [],
        errors: [{ code: 'not_found', message: 'No Coyote found' }],
      };
    }
    const options = found.map((item) => ({ value: item.key, label: describe(item) }));
    return {
      type: 'form',
      step: 'device',
      title: 'Which Coyote?',
      fields: [{ key: 'device', label: 'Coyote', type: 'choice', options, default: options[0]!.value }],
    };
  }

  /** Reads only: nothing that could be felt. */
  async #connect(id: string): Promise<FlowResult> {
    const connection = await this.#context.bluetooth.connect(id);
    try {
      const generation = recognise(connection.characteristics);
      if (!generation) return { type: 'abort', reason: 'not_supported', message: 'This is not a Coyote' };
      const battery = await toLink(connection, generation).readBattery();
      this.#context.log.info({ generation, battery }, 'Coyote recognised');
      return {
        type: 'create',
        title: modelOf(generation),
        data: { id, generation },
        uniqueId: id,
        discovered: [{ source: 'bluetooth', key: id }],
      };
    } finally {
      await connection.close();
    }
  }
}

/** The end of the address tells two of them apart. A real 3.0 announces no name: which one it is shows once connected. */
function describe({ key, name }: DiscoveredItem): string {
  return `${name ? modelOf(guess(name)) : 'Coyote'} (${key.slice(-4)})`;
}
