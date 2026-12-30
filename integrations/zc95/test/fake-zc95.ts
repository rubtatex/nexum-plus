import type { FakeSerialPort, SerialPeer } from '@nexumplus/sdk/testing';

type Json = Record<string, unknown>;

const DETAILS: Record<number, Json> = {
  0: {
    Name: 'U:Mine',
    ButtonA: 'Shock',
    MenuItems: [{ Id: 1, Title: 'Width', Group: 1, Type: 'MIN_MAX', Default: 150, Min: 50, Max: 300, IncrementStep: 10, UoM: 'us' }],
  },
  3: {
    Name: 'Toggle',
    ButtonA: '',
    MenuItems: [
      { Id: 1, Title: 'Speed', Group: 0, Type: 'MIN_MAX', Default: 2000, Min: 500, Max: 4000, IncrementStep: 50, UoM: 'mHz' },
      {
        Id: 2,
        Title: 'Pulse/Cont.',
        Group: 0,
        Type: 'MULTI_CHOICE',
        Default: 0,
        Choices: [
          { Id: 0, Name: 'Continuous' },
          { Id: 1, Name: 'Pulse' },
        ],
      },
      { Id: 3, Title: 'Broken', Type: 'MIN_MAX', Default: 1, Min: 5, Max: 5 },
    ],
  },
};

/** Behaves as its maker documents it: two states, dials that limit, a reset that ends everything. */
export class FakeZc95 {
  serialNumber: string | undefined = 'E66164';
  details = { ...DETAILS };
  running: number | undefined;
  /** 0 to 1000. Kept across patterns until a reset, which is the worst case. */
  set = [0, 0, 0, 0];
  dials = [1000, 1000, 1000, 1000];
  acceptsNumbers = true;
  ignoresReset = false;
  /** Types that get no answer. */
  readonly silentOn = new Set<string>();
  isSilent = false;
  /** Everything received: a type with its fields, or `EOT`. */
  readonly received: string[] = [];
  port: FakeSerialPort | undefined;
  #text = '';

  readonly peer: SerialPeer = (data, port) => {
    this.port = port;
    for (const byte of data) {
      if (byte === 4) {
        this.received.push('EOT');
        if (this.ignoresReset) continue;
        this.running = undefined;
        this.set = [0, 0, 0, 0];
      } else if (byte === 2) this.#text = '';
      else if (byte === 3) this.#take(JSON.parse(this.#text) as Json);
      else this.#text += String.fromCharCode(byte);
    }
  };

  say(message: Json): void {
    this.port?.send(Buffer.from(`\x02${JSON.stringify(message)}\x03`, 'utf8'));
  }

  sayPower(): void {
    const Channels = this.set.map((power, index) => {
      const level = Math.min(power, this.dials[index]!);
      return { Channel: index + 1, OutputPower: Math.floor(level / 2), MaxOutputPower: level, PowerLimit: this.dials[index] };
    });
    this.say({ Type: 'PowerStatus', MsgId: -1, Channels });
  }

  #take({ Type: type, MsgId: id, ...fields }: Json): void {
    this.received.push([type, ...(Object.keys(fields).length > 0 ? [JSON.stringify(fields)] : [])].join(' '));
    if (this.isSilent || this.silentOn.has(String(type))) return;
    const reply = this.#obey(String(type), fields);
    if (reply) this.say({ MsgId: id, Result: 'OK', ...reply });
    else this.say({ Type: 'Ack', MsgId: id, Result: 'ERROR', Error: 'Not now' });
    if (type === 'PatternStart' && reply) this.sayPower();
  }

  #obey(type: string, fields: Json): Json | undefined {
    const isRunning = this.running !== undefined;
    switch (type) {
      case 'GetVersion':
        if (isRunning) return undefined;
        return { Type: 'VersionDetails', ZC95: 'v2.0', WsMajor: 1, WsMinor: 0, ...(this.serialNumber && { SerialNo: this.serialNumber }) };
      case 'GetPatterns':
        return { Type: 'PatternList', Patterns: Object.entries(this.details).map(([id, { Name }]) => ({ Id: Number(id), Name })) };
      case 'GetPatternDetail': {
        if (typeof fields.Id === 'number' && !this.acceptsNumbers) return undefined;
        return { Type: 'PatternDetail', Id: Number(fields.Id), ...this.details[Number(fields.Id)] };
      }
      case 'PatternStart':
        if (isRunning) return undefined;
        this.running = Number(fields.Index);
        return { Type: 'Ack' };
      case 'PatternStop':
        if (!isRunning) return undefined;
        this.running = undefined;
        return { Type: 'Ack' };
      case 'SetPower':
        if (!isRunning) return undefined;
        this.set = [fields.Chan1, fields.Chan2, fields.Chan3, fields.Chan4].map(Number);
        return { Type: 'Ack' };
      default:
        return isRunning ? { Type: 'Ack' } : undefined;
    }
  }
}
