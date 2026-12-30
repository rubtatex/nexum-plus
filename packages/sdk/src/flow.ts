import type { JsonObject } from './json.ts';
import type { DiscoveredItem } from './manifest.ts';
import type { Option } from './device.ts';
import type { Logger } from './integration.ts';
import type { Transports } from './transports.ts';

interface FieldBase {
  key: string;
  label: string;
  description?: string;
  /** True by default. A missing optional value is absent from what the step receives. */
  required?: boolean;
}

/** One input of a form. The server checks the values before the integration receives them. */
export type FormField = FieldBase &
  (
    | { type: 'text'; default?: string; minLength?: number; maxLength?: number; pattern?: string }
    /** Never sent back to a client. */
    | { type: 'password'; maxLength?: number }
    | { type: 'number'; default?: number; min?: number; max?: number; step?: number; unit?: string }
    | { type: 'boolean'; default?: boolean }
    | { type: 'choice'; default?: string; options: Option[] }
  );

export type FormValues = Record<string, string | number | boolean>;

export interface FormError {
  /** Absent when the error is about the whole form. */
  field?: string;
  /** For programs: `not_found`, `wrong_pin`… */
  code: string;
  message: string;
}

export interface FormResult {
  type: 'form';
  /** Name of the step, given back to `submit`. */
  step: string;
  title: string;
  description?: string;
  /** May be empty: "press the button on the device, then continue". */
  fields: FormField[];
  errors?: FormError[];
}

export interface CreateResult {
  type: 'create';
  title: string;
  /** Kept as is, and given to `parseEntry` each time the entry is set up. */
  data: JsonObject;
  /** The flow is refused when an entry of the integration already has it. */
  uniqueId?: string;
  /** What this entry covers, so that it is no longer proposed. The item the flow started from is implied. */
  discovered?: Pick<DiscoveredItem, 'source' | 'key'>[];
}

export interface AbortResult {
  type: 'abort';
  /** For programs: `already_configured`, `not_supported`… */
  reason: string;
  message: string;
}

export type FlowResult = FormResult | CreateResult | AbortResult;

/** The steps that lead to a new entry. One instance per attempt, so it may keep what it learns. */
export interface ConfigFlow {
  start(): FlowResult | Promise<FlowResult>;
  /** Receives values that match the fields of the step. Return the same step with errors to refuse them. */
  submit(step: string, values: FormValues): FlowResult | Promise<FlowResult>;
}

/** A transport opened by a flow is closed before its entry is set up, and when the flow ends in any way. */
export interface FlowContext extends Transports {
  /** Set when the flow starts from something discovered. */
  readonly discovered: DiscoveredItem | undefined;
  /** Existing entries of this integration. */
  readonly entries: readonly { title: string; uniqueId: string | undefined }[];
  readonly log: Logger;
  /** Aborted when the flow is finished, cancelled or has expired. */
  readonly signal: AbortSignal;
  /** Scans for that long and returns what this integration claims and that is not configured yet. */
  discover: (durationMs: number) => Promise<DiscoveredItem[]>;
}
