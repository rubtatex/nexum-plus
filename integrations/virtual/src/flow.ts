import type { ConfigFlow, FlowContext, FlowResult, FormResult, FormValues } from '@nexumplus/sdk';

/** First what the device is called, then what it has. */
export class VirtualFlow implements ConfigFlow {
  readonly #context: FlowContext;
  #name: string;

  constructor(context: FlowContext) {
    this.#context = context;
    this.#name = context.discovered?.name ?? 'Virtual box';
  }

  start(): FlowResult {
    return this.#nameStep();
  }

  submit(step: string, values: FormValues): FlowResult {
    if (step === 'name') {
      this.#name = String(values.name).trim();
      const isTaken = this.#context.entries.some((entry) => entry.title === this.#name);
      if (isTaken) {
        return {
          ...this.#nameStep(),
          errors: [{ field: 'name', code: 'name_taken', message: 'Another virtual device has this name' }],
        };
      }
      return {
        type: 'form',
        step: 'features',
        title: 'What does it have?',
        fields: [
          {
            key: 'channels',
            label: 'Channels',
            type: 'choice',
            default: '2',
            options: ['2', '3', '4'].map((value) => ({ value, label: value })),
          },
          { key: 'lock', label: 'Lock', type: 'boolean', default: true },
        ],
      };
    }
    return {
      type: 'create',
      title: this.#name,
      data: { name: this.#name, channels: Number(values.channels), lock: values.lock === true },
    };
  }

  #nameStep(): FormResult {
    return {
      type: 'form',
      step: 'name',
      title: 'Name the virtual device',
      fields: [
        { key: 'name', label: 'Name', type: 'text', default: this.#name, minLength: 1, maxLength: 64, pattern: '\\S' },
      ],
    };
  }
}
