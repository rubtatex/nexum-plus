import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import type { Auth } from '../access/accounts.ts';
import type { Permission } from '../access/permissions.ts';
import type { ApiContext } from '../api/context.ts';
import { CommandBody, CommandResultSchema, PatternBody, PatternResultSchema, SafetySchema } from '../api/device-schemas.ts';
import { ApiError } from '../api/errors.ts';
import { LogPageSchema } from '../api/history-schemas.ts';
import { LOG_LINES, readLogPage } from '../api/log-page.ts';
import type { CommandResult, PatternResult, Safety } from '../api/types.ts';
import type { CommandKind } from '../devices/commands.ts';
import { deviceTopic } from '../devices/registry.ts';
import { LINE_KINDS, LINE_OUTCOMES } from '../history/model.ts';
import type { TopicState } from '../state/topic-state.ts';
import type { ToolBox, ToolDescription, ToolResult } from './protocol.ts';
import { AutomationView, DeviceView, FullDeviceView, RunView, toAutomationView, toDeviceView, toFullDeviceView, toRunView } from './views.ts';

/** What of the rest of the server the tools use: nothing here can release a stop, nor change a setting. */
export type ToolContext = Pick<ApiContext, 'devices' | 'state' | 'commands' | 'automations' | 'history'> & {
  generalStop: Pick<ApiContext['generalStop'], 'state' | 'stop'>;
};

interface Tool<Input extends Type.TObject = Type.TObject, Output extends Type.TObject = Type.TObject> {
  name: string;
  title: string;
  description: string;
  /** One of them is enough. It is neither listed nor called without. All are in `MCP_PERMISSIONS`: a token holds no other. */
  needs: readonly Permission[];
  /** What the log calls it, for a tool that drives a device. */
  drives?: CommandKind;
  input: Input;
  output: Output;
  hints: Omit<ToolDescription['annotations'], 'openWorldHint'>;
  run: (auth: Auth, input: Static<Input>) => Promise<{ summary: string; data: Static<Output> }>;
}

/** Only for the types of `run`. */
const tool = <Input extends Type.TObject, Output extends Type.TObject>(definition: Tool<Input, Output>) => definition as unknown as Tool;

const strict = { additionalProperties: false };
const READS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
/** It acts on someone, and what it replaces does not come back by itself. */
const DRIVES = { readOnlyHint: false, destructiveHint: true, idempotentHint: false };
/** It only brings to rest, and nothing is lost: a client has no reason to ask before. */
const ENDS = { readOnlyHint: false, destructiveHint: false, idempotentHint: true };

const DeviceId = Type.String({ minLength: 1, maxLength: 80, description: 'The id of the device, from list_devices' });
const CapabilityKey = Type.String({ minLength: 1, maxLength: 64, description: 'The key of the capability' });
const AutomationId = Type.String({ minLength: 1, maxLength: 80, description: 'The id of the automation, from list_automations' });
const FilterId = Type.Optional(Type.String({ minLength: 1, maxLength: 200 }));
const Time = (description: string) => Type.Optional(Type.String({ format: 'date-time', description }));
const Now = Type.String({ description: 'The time of the server, to compare with the times of the run' });
const Run = Type.Union([RunView, Type.Null()], {
  description: 'What it is doing, or did last. Null when it has not run since the server started, or without the permission devices.view',
});
const RunAnswer = Type.Object({ automation: Type.String(), now: Now, run: Run });

/** Every tool there is, in the order they are listed. */
function defineTools({ devices, state, commands, automations, generalStop, history }: ToolContext): Tool[] {
  const stateOf = (id: string): TopicState => state.read(deviceTopic(id)) ?? {};
  const toRunAnswer = (automation: string, shown: TopicState) => ({ automation, now: new Date().toISOString(), run: toRunView(shown) });
  /** It tells the values of devices. */
  const toSeen = (auth: Auth, shown: TopicState) => (auth.permissions.has('devices.view') ? shown : {});

  return [
    tool({
      name: 'list_devices',
      title: 'List devices',
      description:
        'Lists every device with what it can do: each capability with its kind, range, present value, safe value and sensitivity, whether ' +
        'this access token may drive it, why not, and the highest value it gets. Call it first, to learn the ids and keys the other tools need.',
      needs: ['devices.view'],
      input: Type.Object({}, strict),
      output: Type.Object({ devices: Type.Array(DeviceView) }),
      hints: READS,
      run: async (auth) => {
        const listed = devices.list().map((device) => toDeviceView(device, stateOf(device.id), auth));
        const reachable = listed.filter(({ available }) => available).length;
        return { summary: `${count(listed.length, 'device')}, ${reachable} reachable.`, data: { devices: listed } };
      },
    }),
    tool({
      name: 'get_device',
      title: 'Read a device',
      description:
        'Describes one device in full: what list_devices says, what it measures (battery, pressure…), its model, how fast its levels may rise ' +
        'and what a pattern can move along. Use it to look at present values again.',
      needs: ['devices.view'],
      input: Type.Object({ device: DeviceId }, strict),
      output: FullDeviceView,
      hints: READS,
      run: async (auth, input) => {
        const device = devices.get(input.device);
        return { summary: `${device.name} is ${device.available ? 'reachable' : 'unreachable'}.`, data: toFullDeviceView(device, stateOf(device.id), auth) };
      },
    }),
    tool({
      name: 'set_capability',
      title: 'Drive a device',
      description:
        'Sets one capability of one device to a value, at once, on a real device a person may be wearing. The value has the type its kind fixes: ' +
        'a number for level, position and number, true or false for toggle, one of its options for choice, a text for text, nothing for action. A value ' +
        'above the ceiling is lowered, not refused: read `applied`, and `reason` when it differs from `requested`. It ends the pattern ' +
        'playing on that capability, if any. Ask the person before a critical capability leaves its safe value. One marked `isPersonOnly` is always ' +
        'refused: only the person can do it, in the interface of Nexum+.',
      needs: ['devices.control'],
      drives: 'command',
      input: Type.Object({ device: DeviceId, ...CommandBody.properties }, strict),
      output: Type.Object({
        ...CommandResultSchema.properties,
        reason: Type.Union([Type.String(), Type.Null()], { description: 'Why what was applied is not what was requested' }),
      }),
      hints: DRIVES,
      run: async (auth, input) => {
        const result = await commands.execute(auth, input, 'mcp');
        const reason = explainDifference(result);
        return { summary: sayCommand(result, reason), data: { ...result, reason } };
      },
    }),
    tool({
      name: 'start_pattern',
      title: 'Play a pattern',
      description:
        'Plays values over time on a level or a position, instead of many set_capability. The server plays it, under the same ceilings, until it ' +
        'ends or until end_pattern, a command, another pattern or a stop. With `loop` it goes on until then, even once this conversation is ' +
        'over. "From 10 to 40 in 30 s, hold 10 s, repeat" is three points: 10 at `atMs` 0, 40 at 30000, 40 at 40000, with loop.',
      needs: ['devices.control'],
      drives: 'pattern',
      input: Type.Object({ device: DeviceId, ...PatternBody.properties }, strict),
      output: PatternResultSchema,
      hints: DRIVES,
      run: async (auth, input) => {
        const result = await commands.play(auth, input, 'mcp');
        return { summary: sayPattern(result), data: result };
      },
    }),
    tool({
      name: 'end_pattern',
      title: 'End a pattern',
      description: 'Ends the pattern playing on a capability and brings it to its safe value. Does nothing when none plays.',
      needs: ['devices.control'],
      drives: 'pattern_end',
      input: Type.Object({ device: DeviceId, capability: CapabilityKey }, strict),
      output: Type.Object({ device: Type.String(), capability: Type.String() }),
      hints: ENDS,
      run: async (auth, input) => {
        await commands.endPattern(auth, input, 'mcp');
        return { summary: `No pattern plays on ${input.capability} of ${input.device}.`, data: input };
      },
    }),
    tool({
      name: 'stop_everything',
      title: 'Stop everything',
      description:
        'The general stop: brings every device to its safe values, ends every automation and pattern, and refuses commands from then on. Call it at ' +
        'once, without asking, when the person wants to stop or when anything seems wrong. It can be repeated. Only a person can ' +
        'release it, in the interface of Nexum+: no tool does.',
      needs: ['safety.stop'],
      input: Type.Object({}, strict),
      output: SafetySchema,
      hints: ENDS,
      run: async (auth) => {
        const data = await generalStop.stop(auth);
        return { summary: saySafety(data), data };
      },
    }),
    tool({
      name: 'get_stop_state',
      title: 'Read the general stop',
      description: 'Tells whether everything is stopped, since when, by whom, and whether each device confirmed it. While it is, commands are refused.',
      needs: ['safety.stop'],
      input: Type.Object({}, strict),
      output: SafetySchema,
      hints: READS,
      run: async () => ({ summary: saySafety(generalStop.state), data: generalStop.state }),
    }),
    tool({
      name: 'list_automations',
      title: 'List automations',
      description:
        'Lists the automations written by people: what each drives, whether it runs, and whether this access token may start it. `confirm` lists ' +
        'the critical capabilities one may move: ask the person before starting it.',
      needs: ['devices.view'],
      input: Type.Object({}, strict),
      output: Type.Object({ automations: Type.Array(AutomationView) }),
      hints: READS,
      run: async (auth) => {
        const listed = automations.list(auth).map(toAutomationView);
        const running = listed.filter((automation) => automation.running).length;
        return { summary: `${count(listed.length, 'automation')}, ${running} running.`, data: { automations: listed } };
      },
    }),
    tool({
      name: 'get_automation',
      title: 'Read an automation',
      description:
        'Describes one automation and what it is doing: for each branch, the action in progress with its duration and the action to come. Once it has ' +
        'ended, how it ended.',
      needs: ['devices.view'],
      input: Type.Object({ automation: AutomationId }, strict),
      output: Type.Object({ ...AutomationView.properties, now: Now, run: Run }),
      hints: READS,
      run: async (auth, input) => {
        const view = toAutomationView(automations.get(auth, input.automation));
        const { now, run } = toRunAnswer(view.id, automations.stateOf(view.id));
        return { summary: `${view.name} ${view.running ? 'is running' : 'is not running'}.`, data: { ...view, now, run } };
      },
    }),
    tool({
      name: 'start_automation',
      title: 'Start an automation',
      description:
        'Starts an automation. It drives devices with the rights of whoever wrote it, which may go further than this access token, and may run for ' +
        'long. Give the `revision` you read: it is refused if the automation changed since. If its `confirm` is not empty, ask the ' +
        'person first. Follow it with get_automation.',
      needs: ['automations.start'],
      input: Type.Object(
        { automation: AutomationId, revision: Type.String({ minLength: 1, maxLength: 64, description: 'From list_automations or get_automation' }) },
        strict,
      ),
      output: RunAnswer,
      hints: DRIVES,
      run: async (auth, input) => {
        const shown = automations.startBy(auth, input.automation, input.revision);
        return { summary: `${input.automation} is started.`, data: toRunAnswer(input.automation, toSeen(auth, shown)) };
      },
    }),
    tool({
      name: 'stop_automation',
      title: 'Stop an automation',
      description: 'Stops an automation and brings what it had set back to its safe value. Does nothing when it does not run.',
      needs: ['automations.start', 'safety.stop'],
      input: Type.Object({ automation: AutomationId }, strict),
      output: RunAnswer,
      hints: ENDS,
      run: async (auth, input) => {
        const shown = automations.stopBy(auth, input.automation);
        return { summary: `${input.automation} is not running.`, data: toRunAnswer(input.automation, toSeen(auth, shown)) };
      },
    }),
    tool({
      name: 'read_log',
      title: 'Read the log',
      description:
        'Reads the log from the latest line: commands sent to devices and by whom, those that were refused and why, and the life of automations. ' +
        'Commands that follow each other are one line. Filters add up.',
      needs: ['history.view'],
      input: Type.Object(
        {
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: LOG_LINES.max, description: `How many lines at most: ${LOG_LINES.default} by default` })),
          before: Type.Optional(Type.Integer({ minimum: 1, description: 'The `next` of the page before' })),
          device: FilterId,
          capability: FilterId,
          account: FilterId,
          token: FilterId,
          automation: FilterId,
          run: FilterId,
          kinds: Type.Optional(Type.Array(Type.Enum([...LINE_KINDS]), { minItems: 1, maxItems: LINE_KINDS.length })),
          outcomes: Type.Optional(Type.Array(Type.Enum([...LINE_OUTCOMES]), { minItems: 1, maxItems: LINE_OUTCOMES.length })),
          from: Time('Lines that ended before are left out'),
          to: Time('Lines that began after are left out'),
        },
        strict,
      ),
      output: LogPageSchema,
      hints: READS,
      run: async (_auth, input) => {
        const page = await readLogPage(history, input);
        return { summary: `${count(page.lines.length, 'line')}${page.next === null ? '' : ', and there are more'}.`, data: page };
      },
    }),
  ];
}

/** Gives each request the tools its caller has at that moment. */
export function createTools(context: ToolContext): (auth: Auth) => ToolBox {
  const tools = new Map(defineTools(context).map((one) => [one.name, one]));

  async function call(auth: Auth, { needs, drives, input: schema, run }: Tool, input: unknown): Promise<ToolResult> {
    try {
      const isReadable = Value.Check(schema, input);
      if (!isGiven(auth, needs)) {
        // As over HTTP: the log also tells of those refused to someone who may drive nothing.
        if (drives && isReadable) {
          const { device, capability } = input as { device: string; capability: string };
          context.commands.noteRefused(auth, { kind: drives, device, capability, requested: null, code: 'forbidden' });
        }
        throw new ApiError(403, 'forbidden', `Needs the permission ${needs.join(' or ')}`);
      }
      if (!isReadable) throw new ApiError(400, 'invalid_request', sayWrong(schema, input));
      return await run(auth, input);
    } catch (error) {
      if (error instanceof ApiError) return { error: error.toJSON() };
      throw error;
    }
  }

  return (auth) => ({
    list: () => [...tools.values()].filter(({ needs }) => isGiven(auth, needs)).map(describe),
    call: (name, input) => {
      const found = tools.get(name);
      return found && call(auth, found, input);
    },
  });
}

const isGiven = ({ permissions }: Auth, needs: readonly Permission[]) => needs.some((permission) => permissions.has(permission));

function describe({ name, title, description, input, output, hints }: Tool): ToolDescription {
  return { name, title, description, inputSchema: input, outputSchema: output, annotations: { ...hints, openWorldHint: false } };
}

function sayWrong(schema: Type.TObject, input: unknown): string {
  const errors = Value.Errors(schema, input)
    // Said a second time of each property that is too many, as `schema is false`.
    .filter(({ keyword }) => keyword !== 'boolean')
    .map(({ instancePath, message }) => `${instancePath || 'arguments'} ${message}`);
  return [...new Set(errors)].slice(0, 5).join('; ');
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

const CEILINGS = { device: 'the ceiling of the device', account: 'the ceiling of the account', token: 'the ceiling of this access token' };

function explainDifference({ requested, applied, limitedBy }: CommandResult): string | null {
  if (limitedBy) return `Lowered to ${CEILINGS[limitedBy]}`;
  return requested !== null && requested !== applied ? 'Rounded to what the device accepts' : null;
}

const DELIVERIES: Record<CommandResult['delivery'], string> = {
  confirmed: '',
  sent: ' Sent: the device does not acknowledge commands.',
  ramping: ' It is rising to that value.',
  superseded: ' Never sent: a later command replaced it.',
};

function sayCommand({ device, capability, requested, applied, delivery }: CommandResult, reason: string | null): string {
  const what = requested === null && applied === null ? 'done' : reason ? `${String(requested)} requested, ${String(applied)} applied. ${reason}` : `${String(applied)} applied`;
  return `${capability} of ${device}: ${what}.${DELIVERIES[delivery]}`;
}

function sayPattern({ device, capability, durationMs, loop, limitedBy, delivery }: PatternResult): string {
  const limited = limitedBy ? ` Some of its values are lowered to ${CEILINGS[limitedBy]}.` : '';
  return `A pattern of ${durationMs / 1_000} s plays on ${capability} of ${device}${loop ? ', again and again' : ''}.${limited}${delivery === 'superseded' ? DELIVERIES.superseded : ''}`;
}

function saySafety({ active, devices }: Safety): string {
  if (!active) return 'Nothing is stopped: commands are accepted.';
  const doubtful = devices.filter(({ outcome }) => outcome !== 'confirmed').map(({ id, outcome }) => `${id} (${outcome})`);
  const kept = devices.flatMap(({ id, kept: locks }) => locks.map(({ capability }) => `${capability} of ${id}`));
  return [
    'Everything is stopped. Commands are refused until a person releases the stop in the interface.',
    doubtful.length > 0 ? `Not confirmed: ${doubtful.join(', ')}.` : 'Every device confirmed.',
    ...(kept.length > 0 ? [`Left closed by choice: ${kept.join(', ')}.`] : []),
  ].join(' ');
}
