import {
  findPort,
  toPortOptions,
  toPortReference,
  type ConfigFlow,
  type FlowContext,
  type FlowResult,
  type FormError,
  type FormValues,
} from '@nexumplus/sdk';
import { BoxLink, NotTheBox, type Version } from './box-link.ts';
import { toEntryData } from './entry.ts';
import { SETTINGS } from './protocol.ts';

/** The cable says nothing of the box behind it: ask for the port, then see what answers. */
export class BoxFlow implements ConfigFlow {
  readonly #context: FlowContext;

  constructor(context: FlowContext) {
    this.#context = context;
  }

  start(): Promise<FlowResult> {
    return this.#askPort();
  }

  async submit(_step: string, { port }: FormValues): Promise<FlowResult> {
    const { serial } = this.#context;
    const info = findPort(await serial.list(), String(port));
    if (!info) return this.#askPort();
    const connection = await serial.open(info, SETTINGS);
    let version: Version;
    try {
      version = await new BoxLink(connection).identify();
    } catch (error) {
      if (!(error instanceof NotTheBox)) throw error;
      await connection.close();
      return await this.#askPort([{ field: 'port', code: 'not_zc95', message: 'This is not a ZC95' }]);
    } finally {
      await connection.close();
    }
    const { serialNumber } = version;
    return {
      type: 'create',
      title: 'ZC95',
      data: toEntryData({ port: toPortReference(info), patterns: [], ...(serialNumber !== undefined && { serialNumber }) }),
      ...(serialNumber !== undefined && { uniqueId: serialNumber }),
    };
  }

  async #askPort(errors: FormError[] = []): Promise<FlowResult> {
    const options = toPortOptions(await this.#context.serial.list());
    if (options.length === 0) return { type: 'abort', reason: 'no_port', message: 'No free serial port' };
    return {
      type: 'form',
      step: 'port',
      title: 'Where is the ZC95 plugged in?',
      fields: [{ key: 'port', label: 'Port', type: 'choice', options }],
      errors,
    };
  }
}
