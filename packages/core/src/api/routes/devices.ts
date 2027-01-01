import type { FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import type { Auth } from '../../access/accounts.ts';
import { requireAdjustable } from '../../access/command-rights.ts';
import { requireAuth } from '../../access/guard.ts';
import type { CommandKind } from '../../devices/commands.ts';
import type { Device } from '../../devices/device.ts';
import { deviceTopic } from '../../devices/registry.ts';
import type { ApiContext, App } from '../context.ts';
import { AudioTargetsBody } from '../audio-schemas.ts';
import {
  AdjustmentBody,
  CommandBody,
  CommandResultSchema,
  DeviceParams,
  DeviceSchema,
  DeviceStateSchema,
  LimitBody,
  LimitParams,
  PatternBody,
  PatternResultSchema,
  StopSettingBody,
  UpdateDeviceBody,
} from '../device-schemas.ts';
import { ApiError } from '../errors.ts';
import { ErrorSchema } from '../schemas.ts';
import { toDevice as serialize } from '../serialize.ts';

export function registerDeviceRoutes(app: App, { devices, commands, integrations, cards, state, audio }: ApiContext): void {
  const toDevice = (device: Device, auth: Auth) => serialize(device, auth, cards);

  /** The log also tells of those refused to someone who may drive nothing: they never reach the commands. */
  const noteForbidden = (kind: CommandKind) => async (request: FastifyRequest, _reply: unknown, error: Error) => {
    if (!request.auth || !(error instanceof ApiError)) return;
    if (request.auth.permissions.has('devices.control') && error.code !== 'mcp_token_only') return;
    const { id, capability = null } = request.params as { id: string; capability?: string };
    commands.noteRefused(request.auth, { kind, device: id, capability, requested: null, code: error.code });
  };

  app.get(
    '/devices',
    {
      config: { access: 'devices.view' },
      schema: {
        tags: ['devices'],
        summary: 'List devices and describe what they can do',
        description:
          'Devices of enabled integrations, whether or not they can be reached. Live values are in the ' +
          'topics `devices` and `device/<id>`.',
        response: { 200: Type.Array(DeviceSchema), '4xx': ErrorSchema },
      },
    },
    (request) => devices.list().map((device) => toDevice(device, requireAuth(request))),
  );

  app.get(
    '/devices/:id',
    {
      config: { access: 'devices.view' },
      schema: {
        tags: ['devices'],
        summary: 'Describe a device',
        params: DeviceParams,
        response: { 200: DeviceSchema, '4xx': ErrorSchema },
      },
    },
    (request) => toDevice(devices.get(request.params.id), requireAuth(request)),
  );

  app.get(
    '/devices/:id/state',
    {
      config: { access: 'devices.view' },
      schema: {
        tags: ['devices'],
        summary: 'Get the present values of a device',
        description:
          'For clients that do not use the WebSocket. An attribute the device must be asked for is only read ' +
          'while someone subscribes to its topic, and may be old here.',
        params: DeviceParams,
        response: { 200: DeviceStateSchema, '4xx': ErrorSchema },
      },
    },
    (request) => state.read(deviceTopic(devices.get(request.params.id).id)) ?? {},
  );

  app.patch(
    '/devices/:id',
    {
      config: { access: 'devices.configure' },
      schema: {
        tags: ['devices'],
        summary: 'Rename a device',
        description: 'Its id does not change.',
        params: DeviceParams,
        body: UpdateDeviceBody,
        response: { 200: DeviceSchema, '4xx': ErrorSchema },
      },
    },
    (request) => toDevice(devices.rename(request.params.id, request.body.name), requireAuth(request)),
  );

  app.delete(
    '/devices/:id',
    {
      config: { access: 'devices.configure' },
      schema: {
        tags: ['devices'],
        summary: 'Remove a device',
        description:
          'Its entry goes with it when it was the only one. Refused with `device_in_use` when its entry ' +
          'provides others and still provides this one: remove the entry instead.',
        params: DeviceParams,
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    async (request, reply) => {
      await integrations.removeDevice(request.params.id);
      reply.code(204);
      return null;
    },
  );

  app.put(
    '/devices/:id/limits/:capability',
    {
      config: { access: 'devices.configure' },
      schema: {
        tags: ['devices'],
        summary: 'Limit a capability, for everyone',
        description:
          'Replaces the previous limit; null removes it. Never above what the integration declares ' +
          '(`limit_out_of_range`). On a signed range the ceiling holds in both directions. A present value ' +
          'above the new ceiling is lowered at once.',
        params: LimitParams,
        body: LimitBody,
        response: { 200: DeviceSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      const { id, capability } = request.params;
      const { max, maxRise = null } = request.body;
      return toDevice(devices.setLimit(id, { capability, max, maxRise }), requireAuth(request));
    },
  );

  app.put(
    '/devices/:id/general-stop/:capability',
    {
      config: { access: 'devices.configure' },
      schema: {
        tags: ['devices'],
        summary: 'Choose what a general stop does to a lock',
        description:
          'Only for a capability that declares `isStopOptional` (`stop_not_optional`). It is brought to its safe ' +
          'value by default. That is still what happens when its device is disabled or removed, and when the ' +
          'server stops: nothing could open it afterwards.',
        params: LimitParams,
        body: StopSettingBody,
        response: { 200: DeviceSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      const { id, capability } = request.params;
      return toDevice(devices.setKeptAtStop(id, capability, request.body.keep), requireAuth(request));
    },
  );

  app.put(
    '/devices/:id/audio',
    {
      config: { access: 'devices.configure' },
      schema: {
        tags: ['devices'],
        summary: 'Choose where a device is heard',
        description:
          'Only for a device that makes sound (`no_sound`). From its next sound on. `unknown_output` (400) for an output that is ' +
          'neither there nor chosen already.',
        params: DeviceParams,
        body: AudioTargetsBody,
        response: { 200: DeviceSchema, '4xx': ErrorSchema },
      },
    },
    (request) => toDevice(audio.setDeviceTargets(request.params.id, request.body.targets), requireAuth(request)),
  );

  app.put(
    '/devices/:id/adjustments/:capability',
    {
      config: { access: 'devices.configure' },
      schema: {
        tags: ['devices'],
        summary: 'Choose the safe value and the sensitivity of a capability',
        description:
          'Only for a capability that declares `isAdjustable` (`not_adjustable`). Replaces the previous choice. ' +
          'They then count everywhere as declared ones do: general stop, removal, shutdown, limits. A safe value ' +
          'is refused above the limit in force (`safe_value_above_limit`), or above the ceiling of the caller ' +
          '(`exceeds_own_rights`), and so is any choice for something more sensitive than what the caller may ' +
          'drive (`sensitivity_too_high`). What was being sent is dropped.',
        params: LimitParams,
        body: AdjustmentBody,
        response: { 200: DeviceSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      const { id, capability } = request.params;
      const auth = requireAuth(request);
      const device = devices.get(id);
      const target = device.findCapability(capability);
      if (target) requireAdjustable({ auth, device, capability: target }, request.body.safeValue);
      return toDevice(devices.adjust(id, { capability, ...request.body }), auth);
    },
  );

  app.post(
    '/devices/:id/patterns',
    {
      config: { access: 'devices.control' },
      onError: noteForbidden('pattern'),
      schema: {
        tags: ['devices'],
        summary: 'Play values over time on a capability',
        description:
          'For a `level` or a `position`. Answers once it has begun. The server plays it, under the same limits ' +
          'as commands, until it ends or until a command, another pattern or a stop replaces it. A level then ' +
          'keeps its last value. `pattern.<capability>` in the live topic of the device tells that it plays. ' +
          'Errors: those of a command, `not_playable`, `invalid_pattern` and `person_only`.',
        params: DeviceParams,
        body: PatternBody,
        response: { 200: PatternResultSchema, '4xx': ErrorSchema, '5xx': ErrorSchema },
      },
    },
    (request) => commands.play(requireAuth(request), { device: request.params.id, ...request.body }),
  );

  app.delete(
    '/devices/:id/patterns/:capability',
    {
      config: { access: 'devices.control' },
      onError: noteForbidden('pattern_end'),
      schema: {
        tags: ['devices'],
        summary: 'End a pattern',
        description: 'Goes to the safe value of the capability, if it has one. Does nothing when no pattern plays.',
        params: LimitParams,
        response: { 204: Type.Null(), '4xx': ErrorSchema, '5xx': ErrorSchema },
      },
    },
    async (request, reply) => {
      const { id: device, capability } = request.params;
      await commands.endPattern(requireAuth(request), { device, capability });
      reply.code(204);
      return null;
    },
  );

  app.post(
    '/devices/:id/commands',
    {
      config: { access: 'devices.control' },
      onError: noteForbidden('command'),
      schema: {
        tags: ['devices'],
        summary: 'Send a command',
        description:
          'Answers once the command has left. A value above a limit is lowered, not refused: `applied` tells ' +
          'what was used, and `limitedBy` whose ceiling did it. When commands follow each other faster than the device accepts, only the latest is ' +
          'sent. For a slider, prefer the WebSocket message `command`. Errors: `device_not_allowed`, ' +
          '`sensitivity_too_high`, `unknown_device`, ' +
          '`unknown_capability`, `invalid_value`, `value_out_of_range`, `device_unavailable`, ' +
          '`general_stop_active`, `active_too_long`, `device_changed`, `command_refused`, `delivery_failed`, ' +
          '`delivery_timeout`. With `command_refused`, the message says why the device refused. During a general ' +
          'stop, only the safe value of a lock that it left closed is accepted.',
        params: DeviceParams,
        body: CommandBody,
        response: { 200: CommandResultSchema, '4xx': ErrorSchema, '5xx': ErrorSchema },
      },
    },
    (request) => commands.execute(requireAuth(request), { device: request.params.id, ...request.body }),
  );
}
