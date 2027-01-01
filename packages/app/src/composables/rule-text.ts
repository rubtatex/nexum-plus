import type { Problem, Scalar } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';
import { conditionKindOf, isFields, isRange, kindOf, triggerKindOf, type ActionKind } from '../automations/content.ts';
import { parseDuration } from '../automations/duration.ts';
import type { LogLine, ShownAction } from '../automations/timeline.ts';
import { decimalsOf, isNumeric } from '../devices/capabilities.ts';
import { useAutomationsStore } from '../stores/automations.ts';
import { useBlueprintsStore } from '../stores/blueprints.ts';
import { useDevicesStore } from '../stores/devices.ts';
import { useErrorText } from './action.ts';
import { useFormat } from './format.ts';
import { useCapabilityValue } from './question.ts';

export interface Said {
  title: string;
  details: string[];
}

/** Says automations in the chosen language: what they are made of, what they do, and what is wrong with them. */
export function useRuleText() {
  const { t, te } = useI18n();
  const format = useFormat();
  const devices = useDevicesStore();
  const automations = useAutomationsStore();
  const blueprints = useBlueprintsStore();
  const describe = useCapabilityValue();
  const errorText = useErrorText();

  // --- What they name

  const deviceName = (id: string): string => (id === '' ? t('editor.toChoose') : (devices.summaries?.get(id)?.name ?? id));

  const partsOf = (target: string) => {
    const at = target.indexOf('.');
    return at === -1 ? { device: target, key: '' } : { device: target.slice(0, at), key: target.slice(at + 1) };
  };
  function capabilityOf(target: string) {
    const { device, key } = partsOf(target);
    return devices.descriptions.get(device)?.capabilities.find((capability) => capability.key === key);
  }
  function attributeOf(target: string) {
    const { device, key } = partsOf(target);
    return devices.descriptions.get(device)?.attributes.find((attribute) => attribute.key === key);
  }

  /** A command or a value, with its device. */
  function target(name: string, from: 'capability' | 'attribute' = 'capability'): string {
    if (name === '') return t('editor.toChoose');
    const { device, key } = partsOf(name);
    if (key === '') return deviceName(device);
    const capability = from === 'capability' ? capabilityOf(name) : undefined;
    const own = capability?.name ?? attributeOf(name)?.name ?? key;
    const part = capability?.group ? `${capability.group}, ${own}` : own;
    return t('editor.said.of', { part, device: deviceName(device) });
  }

  // --- Values

  function duration(ms: number): string {
    if (ms < 1_000) return format.quantity(ms, 'ms');
    if (ms < 60_000) return format.quantity(ms / 1_000, 's');
    const seconds = Math.round(ms / 1_000);
    const parts = [
      [Math.floor(seconds / 3_600), 'h'],
      [Math.floor(seconds / 60) % 60, 'min'],
      [seconds % 60, 's'],
    ] as const;
    return parts.flatMap(([count, unit]) => (count > 0 ? [format.quantity(count, unit)] : [])).join(' ');
  }
  const written = (value: unknown): string => {
    const ms = parseDuration(value);
    return ms === undefined ? String(value) : duration(ms);
  };
  const drawn = (value: unknown, say: (bound: unknown) => string): string =>
    isRange(value) ? t('editor.said.range', { from: say(value.between[0]), to: say(value.between[1]) }) : say(value);

  function value(name: string, content: unknown, from: 'capability' | 'attribute' = 'capability'): string {
    const known = content as Scalar;
    const capability = from === 'capability' ? capabilityOf(name) : undefined;
    if (capability) return describe(capability, known);
    const attribute = from === 'attribute' ? attributeOf(name) : undefined;
    if (attribute?.kind === 'choice') return attribute.options.find((option) => option.value === known)?.label ?? String(known);
    if (typeof known === 'boolean') return t(known ? 'common.yes' : 'common.no');
    return typeof known === 'number' ? format.quantity(known, attribute?.kind === 'number' ? attribute.unit : undefined) : String(known);
  }
  /** A number next to others of the same command, without its unit. */
  function bare(name: string, content: unknown): string {
    const capability = capabilityOf(name);
    return typeof content === 'number'
      ? format.quantity(content, undefined, capability && isNumeric(capability) ? decimalsOf(capability) : undefined)
      : String(content);
  }

  // --- Rules

  const days = (list: unknown): string =>
    Array.isArray(list) ? list.map((day) => (te(`editor.dayNames.${day}`) ? t(`editor.dayNames.${day}`) : String(day))).join(', ') : '';

  function comparison(source: Record<string, unknown>, from: 'capability' | 'attribute'): string {
    const id = String(source[from]);
    const name = target(id, from);
    const say = (content: unknown) => value(id, content, from);
    if ('changes' in source) return t('editor.said.changes', { name });
    if ('is' in source) return t('editor.said.is', { name, value: say(source.is) });
    if ('above' in source && 'below' in source) {
      return t('editor.said.between', { name, from: say(source.above), to: say(source.below) });
    }
    return 'above' in source
      ? t('editor.said.above', { name, value: say(source.above) })
      : t('editor.said.below', { name, value: say(source.below) });
  }

  function condition(content: unknown): string {
    if (!isFields(content)) return t('editor.toChoose');
    const kind = conditionKindOf(content);
    switch (kind) {
      case 'capability':
      case 'attribute':
        return comparison(content, kind);
      case 'device':
        return `${deviceName(String(content.device))} ${t(`editor.availability.${content.is === 'unavailable' ? 'unavailable' : 'available'}`)}`;
      case 'time':
        return [
          ...('after' in content ? [t('editor.said.after', { time: String(content.after) })] : []),
          ...('before' in content ? [t('editor.said.before', { time: String(content.before) })] : []),
          ...('days' in content ? [days(content.days)] : []),
        ].join(', ');
      case 'all':
      case 'any': {
        const inner = content[kind];
        const link = t(kind === 'all' ? 'editor.said.and' : 'editor.said.or');
        return Array.isArray(inner)
          ? inner.map((item) => (isFields(item) && ('all' in item || 'any' in item) ? `(${condition(item)})` : condition(item))).join(link)
          : '';
      }
      case 'not':
        return t('editor.said.not', { condition: condition(content.not) });
      default:
        return t('editor.toChoose');
    }
  }

  function trigger(content: unknown): string {
    if (!isFields(content)) return t('editor.toChoose');
    const kind = triggerKindOf(content);
    switch (kind) {
      case 'time':
        return [String(content.time), ...('days' in content ? [days(content.days)] : [])].join(', ');
      case 'capability':
      case 'attribute':
        return comparison(content, kind);
      case 'device':
        return `${deviceName(String(content.device))} ${t(`editor.availability.${content.becomes === 'unavailable' ? 'unavailable' : 'available'}`)}`;
      case 'automation': {
        const result = te(`editor.endChoices.${String(content.ends)}`) ? t(`editor.endChoices.${String(content.ends)}`) : String(content.ends);
        return t('editor.said.ends', { name: automationName(content.automation), result });
      }
      case 'button':
        return typeof content.button === 'string' ? t('editor.said.button', { label: content.button }) : t('editor.triggerKinds.button');
      default:
        return t('editor.toChoose');
    }
  }

  const automationName = (id: unknown) => (id === '' ? t('editor.toChoose') : automations.nameOf(String(id)));

  /** An action in a line, whatever is inside it left out. */
  function action(content: unknown): Said {
    const kind = kindOf(content);
    if (!kind || !isFields(content)) return { title: t('editor.toChoose'), details: [] };
    return { title: t(`editor.actionKinds.${kind}`), details: factsOf(kind, content).filter((fact) => fact !== '') };
  }

  function factsOf(kind: ActionKind, content: Record<string, unknown>): string[] {
    const main = content[kind];
    const name = typeof main === 'string' ? main : '';
    const time = (key: string) => drawn(content[key], written);
    const note = typeof content.note === 'string' ? [content.note] : [];
    switch (kind) {
      case 'set': {
        const numeric = isRange(content.to);
        const to = numeric
          ? t('editor.said.range', { from: bare(name, (content.to as { between: unknown[] }).between[0]), to: value(name, (content.to as { between: unknown[] }).between[1]) })
          : value(name, content.to);
        return [target(name), to, ...('over' in content ? [t('editor.said.over', { time: time('over') })] : []), ...note];
      }
      case 'act':
        return [target(name), ...('for' in content ? [t('editor.said.for', { time: time('for') })] : []), ...note];
      case 'play': {
        const points = Array.isArray(content.points) ? content.points.length : 0;
        return [
          target(name),
          t('editor.said.points', points),
          ...(content.loop === true ? [t('editor.said.loop')] : []),
          ...('for' in content ? [t('editor.said.for', { time: time('for') })] : []),
          ...note,
        ];
      }
      case 'end_pattern':
        return [target(name), ...note];
      case 'wait':
        return [time('wait'), ...note];
      case 'wait_until':
        return [condition(main), ...('at_most' in content ? [t('editor.said.atMost', { time: time('at_most') })] : []), ...note];
      case 'repeat':
        return [
          main === 'forever' ? t('editor.said.forever') : t('editor.said.times', { times: drawn(main, String) }),
          ...('until' in content ? [t('editor.said.until', { condition: condition(content.until) })] : []),
          ...note,
        ];
      case 'choose':
      case 'pick':
      case 'together':
        return note;
      case 'start_automation':
      case 'stop_automation':
        return [automationName(main), ...note];
      case 'finish':
        return [te(`editor.finishChoices.${String(main)}`) ? t(`editor.finishChoices.${String(main)}`) : String(main), ...note];
      case 'blueprint':
        return [name === '' ? t('editor.toChoose') : blueprints.nameOf(name)];
    }
  }

  // --- The timeline

  /** What an action does, as it was decided: nothing is left to draw. */
  function shown({ kind, note, target: id = '', value: wanted, applied }: ShownAction): Said {
    const isAutomation = kind === 'start_automation' || kind === 'stop_automation';
    const label = kind === 'finish' && wanted === 'safe' ? 'finishSafe' : kind;
    const what = te(`automations.shown.${label}`) ? t(`automations.shown.${label}`, { name: automations.nameOf(id) }) : kind;
    const details = [
      ...(id !== '' && !isAutomation ? [target(id)] : []),
      ...(kind === 'set' && wanted !== undefined ? [value(id, applied ?? wanted)] : []),
      ...(kind === 'set' && applied !== undefined && applied !== wanted ? [t('automations.limited', { value: value(id, wanted) })] : []),
    ];
    if (note === undefined) return { title: what, details };
    return { title: note, details: kind === 'announced' ? [] : [what, ...details] };
  }

  /** The place of an action, for whoever reads: `/actions/2/choose/0/actions/1` is "Action 3, branch 1, action 2". */
  function place(path: string): string {
    const line = /^line (\d+)$/.exec(path);
    if (line) return t('automations.line', { line: line[1]! });
    const parts = [...path.matchAll(/\/(triggers|conditions|actions|else|choose|pick|together)\/(\d+)/g)].map(([, list, index]) => {
      const name = list === 'choose' || list === 'pick' || list === 'together' ? 'branch' : (list as 'triggers' | 'conditions' | 'actions' | 'else');
      return `${t(`automations.places.${name}`)} ${Number(index) + 1}`;
    });
    return parts.map((part, index) => (index === 0 ? part : part.toLocaleLowerCase())).join(', ');
  }

  // --- What went wrong

  /** Of a run, which did it with the rights of the owner: not those of whoever reads. */
  function failure({ code, message }: { code: string; message: string }): string {
    const known = te(`automations.failures.${code}`) ? t(`automations.failures.${code}`) : errorText({ code, message, refusal: undefined });
    // What the script threw says more than anything else.
    return code === 'script_failed' || code === 'invalid_call' ? `${known} ${message}` : known;
  }

  /** The server writes the log in English, with a code. */
  function logLine({ code, text, level }: LogLine): string {
    if (code === 'script') return text;
    const named = /^(?:Taken by|Taken from) (.+)$/.exec(text)?.[1];
    if (te(`automations.logs.${code}`)) return t(`automations.logs.${code}`, { name: named ?? '' });
    const message = /^Not started: (.+)$/.exec(text)?.[1];
    if (message !== undefined) return t('automations.notStarted', { reason: failure({ code, message }) });
    return level === 'info' ? text : failure({ code, message: text });
  }

  /** Those that say too little by themselves. */
  const VAGUE = new Set(['yaml_syntax', 'unknown_key', 'missing_key', 'invalid_value', 'invalid_pattern', 'too_many', 'script_syntax', 'value_out_of_range', 'unknown_input', 'unused_input', 'input_mismatch', 'invalid_blueprint', 'fixed_reference']);

  /** `content`: what is at the place of the problem. `detail` is the message of the server, in English. */
  function problem({ code, message, path }: Problem, content?: unknown): { text: string; detail: string | undefined } {
    if (content === '' && /\/(?:note|script)$/.test(path)) return { text: t('editor.codes.empty'), detail: undefined };
    if (content === '' || (code === 'invalid_target' && typeof content === 'string' && content.endsWith('.')) || (code === 'invalid_target' && content === undefined)) return { text: t('editor.toChoose'), detail: undefined };
    // Its content is not known when the text is what is written.
    if (code === 'invalid_value' && message === 'It is empty') return { text: t('editor.codes.empty'), detail: undefined };
    if (code === 'limited') {
      const max = /it will get (-?[\d.]+)$/.exec(message)?.[1];
      if (max !== undefined) return { text: t('editor.codes.limitedTo', { max: format.quantity(Number(max)) }), detail: undefined };
    }
    if (te(`editor.codes.${code}`)) return { text: t(`editor.codes.${code}`), detail: VAGUE.has(code) ? message : undefined };
    return { text: errorText({ code, message, refusal: undefined }), detail: undefined };
  }

  return { deviceName, target, capabilityOf, attributeOf, value, duration, condition, trigger, action, shown, place, failure, logLine, problem };
}
