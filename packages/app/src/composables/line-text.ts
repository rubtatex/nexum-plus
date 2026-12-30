import type { LogLine, Scalar } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';
import { isNumeric } from '../devices/capabilities.ts';
import { useDevicesStore } from '../stores/devices.ts';
import { useFormat } from './format.ts';
import { useCapabilityValue } from './question.ts';
import { useRuleText } from './rule-text.ts';

export interface Named {
  id: string;
  name: string;
}

export interface LineSaid {
  /** The automation it is about, for its life. */
  automation: Named | undefined;
  /** What happened, when it is not simply a command. */
  event: string | undefined;
  device: Named | undefined;
  capability: string | undefined;
  /** What it became. What was asked for and refused is among the problems. */
  value: string | undefined;
  /** Refused, limited, failed. */
  problems: string[];
  author: { kind: NonNullable<LogLine['by']>; name: string; automation: string | undefined } | undefined;
  details: string[];
}

/** Says a line of the log in the chosen language. */
export function useLineText() {
  const { t, te } = useI18n();
  const format = useFormat();
  const devices = useDevicesStore();
  const describe = useCapabilityValue();
  const rules = useRuleText();

  /** Why something was refused or failed: it happened to someone else, so not in the words of an answer. */
  function reason(code: string, isAutomation: boolean): string {
    const known = [...(isAutomation ? [`automations.failures.${code}`] : []), `log.codes.${code}`, `errors.${code}`].find((key) => te(key));
    return known === undefined ? code : t(known).replace(/\.$/, '');
  }

  const capabilityOf = (device: string | null, key: string) =>
    device === null ? undefined : devices.descriptions.get(device)?.capabilities.find((capability) => capability.key === key);

  /** As the device calls it now, in the chosen language; as it was called when the device is gone. */
  function nameOf(device: string | null, key: string, recorded: string | null = null): string {
    const capability = capabilityOf(device, key);
    if (!capability) return recorded ?? key;
    return capability.group ? `${capability.group}, ${capability.name}` : capability.name;
  }

  function sayValue({ deviceId, capability: key, unit }: LogLine, value: Scalar): string {
    const capability = key === null ? undefined : capabilityOf(deviceId, key);
    if (capability?.kind === 'toggle' && (value === 0 || value === 1)) return describe(capability, value === 1);
    // What was refused may be of any type.
    if (capability && (!isNumeric(capability) || typeof value === 'number')) return describe(capability, value);
    if (typeof value === 'number') return format.quantity(value, unit ?? undefined);
    return typeof value === 'boolean' ? t(value ? 'device.on' : 'device.off') : String(value);
  }

  function valueOf(line: LogLine): string | undefined {
    const { first, last } = line;
    if (last === null) return undefined;
    const end = sayValue(line, last);
    return line.count < 2 || first === null || first === last ? end : t('log.steps', { first: sayValue(line, first), last: end });
  }

  /** Only when it says more than the two ends. */
  function spreadOf(line: LogLine): string[] {
    const { first, last, lowest, highest, kind } = line;
    if (lowest === null || highest === null || lowest === highest) return [];
    const isKnown = kind !== 'pattern' && lowest === Math.min(Number(first), Number(last)) && highest === Math.max(Number(first), Number(last));
    return isKnown ? [] : [t('editor.said.range', { from: sayValue(line, lowest), to: sayValue(line, highest) })];
  }

  /** How many of those it gathers. Nothing when it is all of them. */
  const some = (n: number, count: number): string => (n < count ? ` (${t('log.someOf', { n, count })})` : '');

  function problemsOf(line: LogLine): string[] {
    const { kind, outcome, code, count, failedCount, limitedBy, limitedCount, requested } = line;
    const problems: string[] = [];
    if (limitedBy !== null) {
      problems.push(t(`log.limitedBy.${limitedBy}`) + some(limitedCount, count) + (requested === null ? '' : `, ${t('automations.limited', { value: sayValue(line, requested) })}`));
    }
    const isAutomation = kind === 'automation_ended';
    const why = code === null ? undefined : reason(code, isAutomation);
    if (outcome === 'refused') {
      const asked = valueOf(line);
      const text = why === undefined ? t('log.outcomes.refused') : t('log.refused', { reason: why });
      problems.push(text + (asked === undefined ? '' : `, ${t('automations.limited', { value: asked })}`));
    }
    if (outcome === 'failed' && (!isAutomation || why !== undefined)) {
      const text = isAutomation ? why! : why === undefined ? t('log.outcomes.failed') : t('log.failed', { reason: why });
      problems.push(text + (isAutomation ? '' : some(failedCount, count)));
    }
    return problems;
  }

  function authorOf({ by, accountName, tokenName, byAutomationId, byAutomationName, trigger }: LogLine): LineSaid['author'] {
    switch (by) {
      case 'account':
        return { kind: by, name: accountName ?? '–', automation: undefined };
      case 'token':
        return { kind: by, name: t('log.tokenOf', { token: tokenName ?? '–', name: accountName ?? '–' }), automation: undefined };
      case 'automation':
        return { kind: by, name: byAutomationName ?? byAutomationId ?? '–', automation: byAutomationId ?? undefined };
      case 'trigger':
        return { kind: by, name: triggerOf(trigger), automation: undefined };
      case null:
        return undefined;
    }
  }

  function triggerOf(place: string | null): string {
    const index = /^\/triggers\/(\d+)$/.exec(place ?? '')?.[1];
    return index === undefined ? (place ?? '–') : t('automations.triggerNumber', { number: Number(index) + 1 });
  }

  /** With whose rights an automation did it. */
  const rightsOf = ({ by, accountName, tokenName }: LogLine): string[] => {
    if (by !== 'automation' || accountName === null) return [];
    return [tokenName === null ? t('automations.rights', { name: accountName }) : t('automations.tokenRights', { name: accountName, token: tokenName })];
  };

  function eventOf(line: LogLine): string | undefined {
    switch (line.kind) {
      case 'command':
        return undefined;
      case 'pattern':
        return t('log.pattern');
      case 'pattern_end':
        return t('log.patternEnd');
      case 'automation_started':
        return t('log.started');
      case 'automation_ended':
        return line.outcome !== null && te(`automations.results.${line.outcome}`) ? t(`automations.results.${line.outcome}`) : t('automations.end');
      case 'automation_taken':
        return t(line.by === 'automation' ? 'log.takenOver' : 'log.taken');
      case 'automation_given_back':
        return t('log.givenBack');
      case 'not_kept':
        return t('log.notKept', line.count);
    }
  }

  function detailsOf(line: LogLine): string[] {
    const { kind, at, until, count, durationMs, patternPoints, patternLoop, patternWith, outcome, code, deviceId } = line;
    const isCommand = kind === 'command' || kind === 'pattern' || kind === 'pattern_end';
    return [
      ...(isCommand && count > 1 ? [t('log.commands', count)] : []),
      ...(isCommand ? spreadOf(line) : []),
      ...(patternPoints === null ? [] : [t('editor.said.points', patternPoints)]),
      ...(patternLoop === true ? [t('editor.said.loop')] : []),
      ...(patternWith === null ? [] : [t('editor.along', { name: patternWith.split(' ').map((key) => nameOf(deviceId, key)).join(', ') })]),
      ...(durationMs ? [t(kind === 'pattern' ? 'editor.said.for' : 'editor.said.over', { time: rules.duration(durationMs) })] : []),
      ...(kind === 'automation_ended' && outcome !== 'failed' && code !== null ? [reason(code, true)] : []),
      ...(count > 1 && Date.parse(until) - Date.parse(at) >= 1_000 ? [t('log.until', { time: format.time(until) })] : []),
      ...rightsOf(line),
    ];
  }

  function say(line: LogLine): LineSaid {
    const { kind, deviceId, deviceName, capability, capabilityName, automationId, automationName } = line;
    const isAbout = automationId !== null && kind.startsWith('automation_');
    return {
      automation: isAbout ? { id: automationId, name: automationName ?? automationId } : undefined,
      event: eventOf(line),
      device: deviceId === null ? undefined : { id: deviceId, name: deviceName ?? deviceId },
      capability: capability === null ? undefined : nameOf(deviceId, capability, capabilityName),
      // A pattern goes through many: its spread tells them.
      value: line.outcome === 'refused' || kind === 'pattern' ? undefined : valueOf(line),
      problems: problemsOf(line),
      author: authorOf(line),
      details: detailsOf(line),
    };
  }

  return { say, nameOf, reason, authorOf };
}
