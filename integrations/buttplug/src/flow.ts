import type { ConfigFlow, DiscoveredItem, FlowContext, FlowResult, FormError, FormValues } from '@nexumplus/sdk';
import { connect, HandshakeError } from './client.ts';
import { DEFAULT_ADDRESS, parseAddress } from './entry.ts';

const MESSAGES = {
  not_buttplug: 'This is not a Buttplug server',
  version_refused: 'This version of Intiface is not supported',
};

export class ButtplugFlow implements ConfigFlow {
  readonly #context: FlowContext;

  constructor(context: FlowContext) {
    this.#context = context;
  }

  start(): FlowResult {
    return this.#addressStep(addressOf(this.#context.discovered) ?? DEFAULT_ADDRESS);
  }

  async submit(_step: string, values: FormValues): Promise<FlowResult> {
    const typed = String(values.address);
    const refuse = (code: string, message: string) => this.#addressStep(typed, [{ field: 'address', code, message }]);
    const address = parseAddress(typed);
    if (!address) return refuse('invalid_address', 'This is not an address');
    // Intiface takes one client at a time, so it would seem unreachable.
    if (this.#context.entries.some(({ uniqueId }) => uniqueId === address)) {
      return refuse('already_configured', 'This server is already added');
    }
    try {
      const client = await connect(address, this.#context.signal);
      client.close();
    } catch (error) {
      if (error instanceof HandshakeError) return refuse(error.code, MESSAGES[error.code]);
      throw error;
    }
    const { hostname } = new URL(address);
    return {
      type: 'create',
      title: hostname === '127.0.0.1' ? 'Intiface' : `Intiface (${hostname})`,
      data: { address, search: values.search === true, toys: [] },
      uniqueId: address,
    };
  }

  #addressStep(address: string, errors: FormError[] = []): FlowResult {
    return {
      type: 'form',
      step: 'address',
      title: 'Where is Intiface?',
      fields: [
        { key: 'address', label: 'Address', type: 'text', default: address, maxLength: 120 },
        { key: 'search', label: 'Search for toys', type: 'boolean', default: true },
      ],
      errors,
    };
  }
}

/** Its name on the network may not be understood by this machine: an address is preferred. */
function addressOf(item: DiscoveredItem | undefined): string | undefined {
  if (!item) return undefined;
  const { addresses, host, port } = item.properties;
  const ipv4 = Array.isArray(addresses) ? addresses.find((address) => address.includes('.')) : undefined;
  const found = ipv4 ?? (typeof host === 'string' ? host : undefined);
  return found === undefined ? undefined : parseAddress(`${found}:${String(port)}`);
}
