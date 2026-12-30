import {
  CommandRefusal,
  SerialLines,
  TransportError,
  type CapabilityValue,
  type Delivery,
  type DriverCommand,
  type ReportedValues,
  type SerialConnection,
  type SerialPortReference,
  type StopOptions,
} from '@nexumplus/sdk';
import { decode, encode, toValues, type Announcement, type Description, type Field } from './description.ts';
import { parseAnswer, parsePairs, readSetValue, setCommand } from './protocol.ts';

const ARDUINO = '2341';
/** What an Arduino board sends once it has restarted, which opening its port makes it do. */
const READY = 0x07;
const READY_MS = 3_000;
/** The first command is often lost, and other boards may restart too without telling. */
const CLEAR_MS = 250;
const CLEAR_ATTEMPTS = 16;
/** The list of attributes may be long, at a thousand characters per second. */
const ANNOUNCEMENT_MS = 1_500;
const COMMAND_MS = 250;
const STATUS_MS = 750;
/** In a row, before the component is considered gone. */
const MAX_SILENCES = 3;

/** Something answers, but not as a component does. */
export class NotAComponent extends Error {
  override readonly name = 'NotAComponent';
}

/** The exchange that tells what is there. Nothing else is sent. */
export async function announce(
  connection: SerialConnection,
  { vendorId }: SerialPortReference,
): Promise<{ lines: SerialLines; announcement: Announcement }> {
  const ready = vendorId === ARDUINO ? waitUntilReady(connection) : undefined;
  const lines = new SerialLines(connection, { timeoutMs: COMMAND_MS });
  await ready;
  await clear(lines);
  const ask = async (command: string) => {
    try {
      return fromWire(
        await lines.ask(command, { isReply: (line) => line.startsWith(`${command};`), timeoutMs: ANNOUNCEMENT_MS }),
      );
    } catch (error) {
      throw isTimeout(error) ? new NotAComponent(`No answer to "${command}"`) : error;
    }
  };
  const introduction = await ask('introduce');
  return { lines, announcement: { introduction, attributes: await ask('attributes') } };
}

/** Goes on after a while in any case: whether it answers tells more. */
function waitUntilReady(connection: SerialConnection): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      stopListening();
      resolve();
    };
    const timer = setTimeout(finish, READY_MS);
    const stopListening = connection.onData((data) => {
      if (data.includes(READY)) finish();
    });
    void connection.closed.then(finish);
  });
}

async function clear(lines: SerialLines): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await lines.ask('clear', { timeoutMs: CLEAR_MS });
      return;
    } catch (error) {
      if (!isTimeout(error) || attempt === CLEAR_ATTEMPTS) throw error;
    }
  }
}

/** A component over one connection. */
export class Component {
  /** Why it was closed, when the component stopped answering. */
  failure: Error | undefined;
  readonly #connection: SerialConnection;
  readonly #lines: SerialLines;
  readonly #description: Description;
  readonly #report: (values: ReportedValues) => void;
  #last: Promise<unknown> = Promise.resolve();
  #silences = 0;
  /** Incremented by each stop: what still waits is dropped. */
  #stops = 0;
  /** Incremented when something is set: a status read meanwhile is worth nothing. */
  #changes = 0;

  constructor(
    connection: SerialConnection,
    lines: SerialLines,
    description: Description,
    report: (values: ReportedValues) => void,
  ) {
    this.#connection = connection;
    this.#lines = lines;
    this.#description = description;
    this.#report = report;
  }

  /** Undefined when something was set meanwhile. */
  async read(): Promise<ReportedValues | undefined> {
    const changes = this.#changes;
    const data = await this.#ask('status', STATUS_MS);
    return changes === this.#changes ? toValues(this.#description.fields, parsePairs(data)) : undefined;
  }

  async send({ capability, value }: DriverCommand): Promise<Delivery> {
    const field = this.#description.fields.find(({ key }) => key === capability);
    if (!field?.capability) throw new Error(`Nothing to drive under "${capability}"`);
    const applied = await this.#set(field, value);
    if (applied !== value) this.#report({ capabilities: { [capability]: applied } });
    return 'confirmed';
  }

  /** There is no command for it: everything that has a safe value goes to it, before what still waits. */
  async stop(safeValues: StopOptions['safeValues']): Promise<Delivery> {
    this.#stops += 1;
    const driven = this.#description.fields.filter(({ capability }) => capability);
    const safeValueOf = ({ key }: Field) => safeValues[key] ?? null;
    const safe = driven.filter((field) => safeValueOf(field) !== null);
    const outcomes = await Promise.allSettled(
      safe.map(async (field) => {
        const safeValue = safeValueOf(field);
        if ((await this.#set(field, safeValue)) !== safeValue) throw new Error(`"${field.key}" is not at its safe value`);
      }),
    );
    const failure = outcomes.find((outcome) => outcome.status === 'rejected');
    if (failure) throw failure.reason;
    // Nothing could be done about what it has.
    return driven.length > 0 && safe.length === 0 ? 'sent' : 'confirmed';
  }

  /** Gives what the component says that it now has. */
  async #set({ source }: Field, value: CapabilityValue): Promise<CapabilityValue> {
    const { generation } = this.#description.introduction;
    const command = setCommand(source.name, encode(value), generation);
    this.#changes += 1;
    try {
      return decode(source.type, readSetValue(await this.#ask(command, COMMAND_MS), generation));
    } finally {
      this.#changes += 1;
    }
  }

  /** One at a time. Gives the data of the answer, and throws when the component refuses. */
  #ask(command: string, timeoutMs: number): Promise<string> {
    const stops = this.#stops;
    const answer = this.#last.then(async () => {
      if (stops !== this.#stops) throw new Error('Stopped meanwhile');
      const sent = toWire(command);
      try {
        const line = await this.#lines.ask(sent, { isReply: (reply) => reply.split(';')[0] === sent, timeoutMs });
        this.#silences = 0;
        return fromWire(line);
      } catch (error) {
        if (isTimeout(error)) await this.#noteSilence();
        throw error;
      }
    });
    this.#last = answer.catch(() => {});
    return answer.then((line) => {
      const { data, error } = parseAnswer(line, this.#description.introduction.generation);
      if (error !== undefined) throw new CommandRefusal('refused', `The component refused: ${error}`);
      return data;
    });
  }

  async #noteSilence(): Promise<void> {
    this.#silences += 1;
    if (this.#silences < MAX_SILENCES) return;
    this.failure = new TransportError('timeout', 'The component no longer answers');
    await this.#connection.close();
  }
}

const isTimeout = (error: unknown) => error instanceof TransportError && error.code === 'timeout';

/** Lines are carried one byte per character, and components write UTF-8. */
const toWire = (text: string) => Buffer.from(text, 'utf8').toString('latin1');
const fromWire = (line: string) => Buffer.from(line, 'latin1').toString('utf8');
