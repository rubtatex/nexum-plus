import {
  parseIdentity,
  toFields,
  toInteger,
  toList,
  toRange,
  toText,
  type Dialect,
  type Fields,
  type Toy,
  type ToyOutput,
  type ToySensor,
} from './toy.ts';

/** https://buttplug.io/docs/spec: Intiface Engine 4 and later. */
export const SPEC_V4: Dialect = {
  hello: (ClientName) => ['RequestServerInfo', { ClientName, ProtocolVersionMajor: 4, ProtocolVersionMinor: 0 }],
  isAccepted: ({ ProtocolVersionMajor }) => ProtocolVersionMajor === 4,

  parseList: ({ Devices }) =>
    toList(Object.values(toFields(Devices))).flatMap((device): Toy[] => {
      const identity = parseIdentity(device);
      if (!identity) return [];
      const features = toList(Object.values(toFields(device.DeviceFeatures)));
      return [{ ...identity, outputs: features.flatMap(parseOutputs), sensors: features.flatMap(parseSensors) }];
    }),

  parseReading: (name, { DeviceIndex, FeatureIndex, Reading }) => {
    const [type, data] = Object.entries(toFields(Reading))[0] ?? [];
    const [toy, sensor] = [toInteger(DeviceIndex), toInteger(FeatureIndex)];
    const value = toInteger(toFields(data).Value);
    if (name !== 'InputReading' || !type || toy === undefined || sensor === undefined) return undefined;
    return { toy, sensor, type, values: value === undefined ? [] : [value] };
  },

  drive: (toy, output, Value, Duration) => [
    'OutputCmd',
    {
      DeviceIndex: toy.index,
      FeatureIndex: output.index,
      Command: { [output.type]: output.duration ? { Value, Duration } : { Value } },
    },
  ],

  read: (toy, sensor) => input(toy, sensor, 'Read'),
  subscribe: (toy, sensor) => input(toy, sensor, 'Subscribe'),
  unsubscribe: (toy, sensor) => input(toy, sensor, 'Unsubscribe'),

  // A stop also ends subscriptions unless told otherwise, and someone may still be watching.
  stop: (toy) => ['StopCmd', { DeviceIndex: toy.index, Inputs: false, Outputs: true }],
  stopAll: () => ['StopCmd', { Inputs: true, Outputs: true }],
};

function input(toy: Toy, sensor: ToySensor, Command: string): [string, Fields] {
  return ['InputCmd', { DeviceIndex: toy.index, FeatureIndex: sensor.index, Type: sensor.type, Command }];
}

function parseOutputs({ FeatureIndex, FeatureDescription, Output }: Fields): ToyOutput[] {
  const index = toInteger(FeatureIndex);
  const types = toFields(Output);
  if (index === undefined) return [];
  return Object.entries(types).flatMap(([type, details]): ToyOutput[] => {
    // The same motor driven another way: a move with a duration is the gentler of the two.
    if (type === 'Position' && 'HwPositionWithDuration' in types) return [];
    const range = toRange(toFields(details).Value);
    if (!range) return [];
    const isMove = type === 'HwPositionWithDuration';
    const duration = toRange(toFields(details).Duration) ?? { min: 0, max: Infinity };
    return [
      { type, index, description: toText(FeatureDescription), ...range, ...(isMove && { duration }), message: 'OutputCmd' },
    ];
  });
}

function parseSensors({ FeatureIndex, FeatureDescription, Input }: Fields): ToySensor[] {
  const index = toInteger(FeatureIndex);
  if (index === undefined) return [];
  return Object.entries(toFields(Input)).flatMap(([type, details]): ToySensor[] => {
    const { Command, Value } = toFields(details);
    const commands: unknown[] = Array.isArray(Command) ? Command : [];
    const isReadable = commands.includes('Read');
    if (!isReadable && !commands.includes('Subscribe')) return [];
    // The text of the specification says one range, its example a list of ranges.
    const range = toRange(Value) ?? (Array.isArray(Value) ? toRange(Value[0]) : undefined);
    return [{ type, index, description: toText(FeatureDescription), ranges: [range ?? {}], isReadable }];
  });
}
