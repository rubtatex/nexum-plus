import {
  parseIdentity,
  toFields,
  toInteger,
  toList,
  toRange,
  toText,
  type Dialect,
  type Fields,
  type Message,
  type Toy,
  type ToyOutput,
  type ToySensor,
} from './toy.ts';

/** https://buttplug.io/docs/spec-v3/spec: Intiface before its engine 4. */
export const SPEC_V3: Dialect = {
  hello: (ClientName) => ['RequestServerInfo', { ClientName, MessageVersion: 3 }],
  isAccepted: ({ MessageVersion }) => MessageVersion === 3,

  parseList: ({ Devices }) => toList(Devices).flatMap((device) => parseToy(device) ?? []),

  parseReading: (name, { DeviceIndex, SensorIndex, SensorType, Data }) => {
    const [toy, sensor, type] = [toInteger(DeviceIndex), toInteger(SensorIndex), toText(SensorType)];
    if (name !== 'SensorReading' || toy === undefined || sensor === undefined) return undefined;
    return { toy, sensor, type, values: Array.isArray(Data) ? Data.filter((value) => typeof value === 'number') : [] };
  },

  drive: ({ index: DeviceIndex }, { message, type, index: Index, max }, value, Duration): Message => {
    const fraction = toFraction(Math.abs(value), max);
    switch (message) {
      case 'RotateCmd':
        return [message, { DeviceIndex, Rotations: [{ Index, Speed: fraction, Clockwise: value >= 0 }] }];
      case 'LinearCmd':
        return [message, { DeviceIndex, Vectors: [{ Index, Duration, Position: fraction }] }];
      default:
        return ['ScalarCmd', { DeviceIndex, Scalars: [{ Index, Scalar: fraction, ActuatorType: type }] }];
    }
  },

  read: (toy, sensor) => ask('SensorReadCmd', toy, sensor),
  subscribe: (toy, sensor) => ask('SensorSubscribeCmd', toy, sensor),
  unsubscribe: (toy, sensor) => ask('SensorUnsubscribeCmd', toy, sensor),

  stop: (toy) => ['StopDeviceCmd', { DeviceIndex: toy.index }],
  stopAll: () => ['StopAllDevices', {}],
};

/** Also what `DeviceAdded` carries. */
export function parseToy(device: Fields): Toy | undefined {
  const identity = parseIdentity(device);
  if (!identity) return undefined;
  const messages = toFields(device.DeviceMessages);
  const readable = parseSensors(messages.SensorReadCmd, true);
  const isAlsoReadable = ({ type, description }: ToySensor) =>
    readable.some((sensor) => sensor.type === type && sensor.description === description);
  return {
    ...identity,
    outputs: (['ScalarCmd', 'RotateCmd', 'LinearCmd'] as const).flatMap((name) => parseOutputs(name, messages[name])),
    sensors: [...readable, ...parseSensors(messages.SensorSubscribeCmd, false).filter((one) => !isAlsoReadable(one))],
  };
}

function ask(name: string, toy: Toy, sensor: ToySensor): Message {
  return [name, { DeviceIndex: toy.index, SensorIndex: sensor.index, SensorType: sensor.type }];
}

/** The place in the list is how messages name each of them, so nothing is dropped before counting. */
function parseOutputs(message: 'ScalarCmd' | 'RotateCmd' | 'LinearCmd', list: unknown): ToyOutput[] {
  return toList(list).flatMap(({ StepCount, ActuatorType, FeatureDescriptor }, index): ToyOutput[] => {
    const max = toInteger(StepCount);
    const type = toText(ActuatorType) || (message === 'RotateCmd' ? 'Rotate' : '');
    if (max === undefined) return [];
    return [
      {
        type,
        index,
        description: toText(FeatureDescriptor),
        min: message === 'RotateCmd' ? -max : 0,
        max,
        ...(message === 'LinearCmd' && { duration: { min: 0, max: Infinity } }),
        message,
      },
    ];
  });
}

function parseSensors(list: unknown, isReadable: boolean): ToySensor[] {
  return toList(list).map(({ SensorType, SensorRange, FeatureDescriptor }, index) => ({
    type: toText(SensorType),
    index,
    description: toText(FeatureDescriptor),
    ranges: Array.isArray(SensorRange) && SensorRange.length > 0 ? SensorRange.map((range) => toRange(range) ?? {}) : [{}],
    isReadable,
  }));
}

/** The server multiplies by the number of steps and rounds up: 7 / 25 would become 8 steps out of 25. */
function toFraction(steps: number, count: number): number {
  const fraction = steps / count;
  return fraction * count > steps ? fraction - Number.EPSILON : fraction;
}
