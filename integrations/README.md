# Writing an integration

One folder per official integration, named after its id. One that lives in its own repository is written the same way:
see [Publishing a community integration](#publishing-a-community-integration). They ship with the server, are disabled by default, and
their code is not loaded while they are. [`virtual`](virtual) is the complete example this guide refers to. Every
type is documented where it is declared, in [`packages/sdk/src`](../packages/sdk/src); how the server works is in
[docs/architecture.md](../docs/architecture.md). What is stable in the SDK, and how it changes, is in [its README](../packages/sdk/README.md).

| Path                  | Content                                                                            |
| --------------------- | ---------------------------------------------------------------------------------- |
| `manifest.json`       | What the server reads without loading anything                                     |
| `src/index.ts`        | The code, whose default export is the result of `defineIntegration`                |
| `cards/*.js`          | The JavaScript of custom cards, if any                                             |
| `translations/*.json` | Its texts in other languages: `fr.json`, `de.json`                                 |
| `test/*.test.ts`      | Run by `npm test` with all the others                                              |
| `package.json`, `tsconfig.json`, `tsconfig.build.json` | Copy those of `virtual`                           |

Source runs as it is on Node 26: no `enum`, no parameter properties, imports with `.ts`. Do not add a library that
has to be compiled.

## Manifest

```json
{
  "id": "acme",
  "name": "Acme box",
  "description": "Two-channel boxes, over USB.",
  "version": "0.1.0",
  "apiVersion": 1,
  "official": true,
  "transports": ["serial"],
  "discovery": [{ "source": "serial", "properties": { "vendorId": "0403", "manufacturer": "acme*" } }]
}
```

`transports` lists what the integration uses: `serial`, `bluetooth`, `network`. `discovery` says what it recognises,
one matching entry being enough:

| `source`    | `properties`                                                                              |
| ----------- | ----------------------------------------------------------------------------------------- |
| `serial`    | `vendorId`, `productId` (four hexadecimal digits), `serialNumber`, `manufacturer`          |
| `bluetooth` | `name`, `service` (a uuid in any form), `manufacturerId` (a number)                       |
| `mdns`      | `type` (required, such as `_http._tcp`), `name`, `txt` (`key=value`)                      |

Text ignores case and `*` stands for anything. Do not claim a USB adapter chip that many products share (FTDI,
CH340, CP210x) by its ids alone: leave `discovery` out, and let the flow ask for the port. A Bluetooth device
often announces neither all its services nor its name at once: prefer the name, or list both in two entries.

## Reaching the hardware

Never open hardware yourself: `serial` and `bluetooth` come with the context of the flow and of the entry. The server
closes what is left open. Everything they throw is a `TransportError` with a `code` (`port_in_use`, `unreachable`,
`timeout`…) that the interface already says in every language.

- `serial.list()`, `serial.open(port, settings)`. A path changes when the cable is plugged in elsewhere: keep
  `toPortReference(port)` in the entry, and give it to `open`.
- `SerialLines` for a protocol in lines of text: `ask` sends one and waits for its reply, `send` expects none,
  `onLine` gets what the device says by itself. For a binary protocol, find the messages in `onData` and give them to
  a `RequestQueue`, which works the same way.
- `bluetooth.scan(durationMs)`, `bluetooth.connect(id)`, then `read`, `write`, `subscribe` on the connection.
  Uuids may be written in any form.
- For the network, use what Node has: `fetch`, `WebSocket`, `node:net`. Give them the `signal` of the entry.
- Many boards restart when their port is opened: ask again for a few seconds before giving up.

## Flow

A flow leads from nothing, or from something discovered, to an entry. Each step returns a form, an entry to create,
or a reason to give up. The server checks values against the fields first.

When the device cannot be recognised by itself, offer the free ports and check what answers **before** creating
the entry. The server never writes to a port that nobody chose.

```ts
createFlow: ({ serial, discovered }) => {
  const askPort = async (errors: FormError[] = []): Promise<FlowResult> => {
    const options = toPortOptions(await serial.list());
    if (options.length === 0) return { type: 'abort', reason: 'no_port', message: 'No free serial port' };
    const found = String(discovered?.properties.path ?? '');
    const isFree = options.some(({ value }) => value === found);
    return {
      type: 'form',
      step: 'port',
      title: 'Where is the box plugged in?',
      fields: [{ key: 'port', label: 'Port', type: 'choice', options, ...(isFree && { default: found }) }],
      errors,
    };
  };
  const isAcme = async (port: SerialPortReference): Promise<boolean> => {
    const connection = await serial.open(port, SETTINGS);
    try {
      return (await new SerialLines(connection).ask('version')).startsWith('acme');
    } finally {
      await connection.close();
    }
  };
  return {
    start: () => askPort(),
    submit: async (_step, { port }) => {
      const info = findPort(await serial.list(), String(port));
      if (!info) return askPort();
      // Closed by then: a port that is still open would be missing from the list.
      if (!(await isAcme(info))) {
        return askPort([{ field: 'port', code: 'not_acme', message: 'This is not an Acme box' }]);
      }
      return { type: 'create', title: 'Acme box', data: { port: { ...toPortReference(info) } } };
    },
  };
},
```

- A `TransportError` that a step lets through shows the same form again with that error: no need to catch it.
- `discover(durationMs)` scans and returns what the integration claims and is not configured yet, for a flow started by
  hand. `bluetooth.scan` returns everything around.
- `uniqueId` refuses the same device twice. Use a serial number or an address, never a path.
- A step has 60 seconds. A text field with a `default` is proposed in the language of the user.

## Entry and devices

`parseEntry` checks the stored data, which an older version may have written. `setup` declares the devices, starts
connecting **in the background**, and returns what to do at the end.

```ts
setup: ({ serial, data, signal, log, addDevice }) => {
  let lines: SerialLines | undefined;
  const send = async (line: string): Promise<Delivery> => {
    if (!lines) throw new TransportError('closed', 'Not connected');
    await lines.ask(line);
    return 'confirmed';
  };
  const device = addDevice(DESCRIPTOR, {
    send: ({ capability, value }) => send(`${capability} ${value}`),
    stop: () => send('stop'),
  });
  void keepConnected({
    signal,
    connect: async () => {
      const connection = await serial.open(data.port, SETTINGS);
      const opened = new SerialLines(connection);
      try {
        device.setInfo({ firmware: await opened.ask('version') });
      } catch (error) {
        // Otherwise the port stays taken, and the next attempt fails.
        await connection.close();
        throw error;
      }
      lines = opened;
      device.setAvailable();
      void connection.closed.then(() => {
        lines = undefined;
        device.setUnavailable();
      });
      return connection;
    },
    onError: (error) => log.warn({ err: error }, 'box unreachable'),
  });
},
```

- `key` identifies the device for good; the name is only used the first time.
- `setAvailable` takes the values the device has. What is not reported is brought to its safe value. Never send
  previous values again by yourself.
- `send` resolves with `confirmed` when the device acknowledges, `sent` when it cannot, and rejects when the command did
  not leave. It is not called again for the same capability before it settles, and values are already checked and
  limited. `minCommandIntervalMs` (50 by default) is the pace the device can follow.
- When the device refuses for a reason worth telling, throw `new CommandRefusal('no_pattern', 'No pattern is running')`:
  whoever sent the command reads that message, translated like your other texts. Any other error is only logged, and
  the interface says that the command could not be sent.
- `report` gives what changed by itself. A value reported while `send` runs for the same capability wins over the one
  being sent.
- `override` is for a device that puts its outputs back by itself, on a change of mode for example. Give it the values
  they now have: the rise, the pattern and the commands that were under way are forgotten,
  except a command that asks for less.
- `setCeilings` in the driver receives the highest value allowed for each number, before `addDevice` returns and then
  each time it changes. Implement it only for a device that has a ceiling of its own, and send it again after each
  connection.
- Values that must be polled are read in `watch` only, while someone looks.
- At the end, devices are made safe first, then `signal` is aborted and the teardown runs, with links still open.
- An integration shares the process of the server: never block it, or the general stop waits too.

## Capabilities and safety

Choose the `kind` for how it is driven, the `role` for what it means, and the `sensitivity` for what it can do:
`none` (a light), `low` (felt, harmless), `high` (can hurt: e-stim, shock, constriction), `critical` (can injure or
trap: inflation, heat, a lock).

- From `high`, state `linkLoss`, what the device does by itself when the link is lost, and `limits`: `max` for a
  number, `maxActiveMs` otherwise. Write what the manual says or what was tried on the device; otherwise `unknown`.
- `limits.max` is what the device can do, since no one can go above it. When that is more than anybody should meet by
  surprise, declare an `initialLimit` too: it becomes the limit of the user the first time, who may raise or remove it.
- `maxRise` protects from sudden rises. The server applies it; do not write ramps.
- `safeValue` is what a stop sends. `null` is for what has no safer value: a mode, or a place. Nothing is then
  sent to it, on connection nor by a stop.
- Provide `stop` when the device has one command that stops everything. It must work whatever is being sent, and
  resolve within 1.5 seconds. If it fails, the safe values are sent.
- `isStopOptional: true` on a `lock` lets the user choose that a general stop leaves it as it is. The keys then come in
  `keep`: do not touch these. It opens in every other case, so never keep it closed by yourself.
- `isAdjustable: true` is for what you cannot judge, such as the outputs of a device that people build. Declare the most
  cautious `safeValue` and `sensitivity`: whoever configures the device may choose others. `stop` is then required, and
  must use the `safeValues` it receives.
- `isPersonOnly: true` is for what no program may do by itself, such as re-arming after an emergency stop. A signed-in person and an API
  token may send it; automations, patterns and AI assistants are refused (`person_only`). Its `safeValue` is `null`, as the server never sends
  it. It is there since the SDK 1.1: an earlier server refuses the description, so leave the capability out when the entry has no `audio`.

## Sound

`audio` of the entry plays sounds and brings outputs. It is there since the SDK 1.1: look whether it is, as an earlier server has none.

```ts
const voice = addDevice({ ...DESCRIPTOR, playsAudio: true }, driver);
const sound = audio.play(voice, { format: { encoding: 's16le', sampleRate: 22_050, channels: 1 }, samples: engine.stdout });
await sound.ended;
```

- Do not ask where a sound is heard: users choose it, for the server and for each device that declares `playsAudio`.
- `samples` is read as it is heard, so write it as it comes. `ended` rejects with an `AudioError` when it was heard nowhere, or with the error of
  `samples`. When `ended` settles, what makes the samples has to be stopped.
- An output plays one sound at a time: yours takes the place of what it plays, whichever device that comes from, and the next one takes the
  place of yours. `ended` then resolves, as after a stop, once yours has nowhere left to play.
- The general stop ends your sounds. Bound by yourself what could go on for ever.

An output is a speaker, or anything that plays:

```ts
const output = audio.addOutput({
  key: 'kitchen',
  name: 'Kitchen',
  play: async ({ getUrl }) => {
    await speaker.playUrl(getUrl(speaker.address));
    return { ended: speaker.waitUntilIdle(), stop: () => speaker.stop() };
  },
});
```

- `getUrl` is for a device that fetches by itself: a WAV it reads without signing in, only while this sound lasts. Give the address of the device, so
  that it gets one it can reach. `openSamples` is for a link of your own.
- `ended` resolves once it was heard, not once it was sent. `stop` has one second.
- One sound at a time: `play` is called once the former one was stopped, or had its second. A `stop` that comes late, because `play` took long
  to answer, must not end the sound that followed.
- `setAvailable(false)` when it cannot be reached. Outputs disappear with the entry.

## Patterns

The server plays patterns on every `level` and `position`, with ordinary commands: nothing to declare. Declare
`pattern` only for a device that takes several points at once, and implement `play`.

| Device                                                             | Declare                                                       |
| ------------------------------------------------------------------ | ------------------------------------------------------------- |
| Takes one value at a time, or one position with a duration          | nothing                                                       |
| Takes 100 ms made of four pulses, each with an intensity and a frequency | `{ stepMs: 25, pointsPerFrame: 4, with: ['frequency'] }` |
| Keeps several moves in advance                                     | `{ stepMs: 100, pointsPerFrame: 3 }` on the `position`        |

`play` receives a frame each time the previous one is over: `pointsPerFrame` points, with their value, their duration
and the value of each capability named by `with`. For a level, each lasts exactly `stepMs`, and a frame at least 20 ms.
For a position, `stepMs` is the shortest move and `durationMs` the time to get there.

- Two channels of a device are in step but arrive in two calls. If one message carries both, keep the last frame of
  each and send the message a moment after the first call.
- Do not run a timer of your own to repeat frames. If the device goes on by itself after the last one, that is what
  `send` or `stop` must end.
- What a frame still holds must be dropped as soon as `send` or `stop` is called.

## Cards

On a dashboard, a device can always be shown by its plain card, and by those its description lists in `cards`.

```ts
cards: [
  {
    type: 'blocks',
    key: 'outputs',
    name: 'Outputs',
    blocks: [
      { type: 'group', title: 'Channels', blocks: [{ type: 'capabilities', layout: 'row', capabilities: ['channel_a', 'channel_b'] }] },
      { type: 'attributes', attributes: ['battery'] },
    ],
  },
  { type: 'custom', key: 'dial' },
],
```

Prefer **blocks**: `group` (one level), `capabilities` (in a `column`, or a `row`), `attributes`, `heading` and `text`. The
interface draws them with its own controls. They name capabilities and attributes of the same description, and hold
nothing else: no address, no expression, no action. Keep the `key` for good: dashboards refer to it.

A **custom card** is JavaScript, for what blocks cannot draw. Declare it in the manifest too:

```json
"cards": [{ "key": "dial", "name": "Rotation dial", "module": "cards/dial.js" }]
```

[`virtual/cards/dial.js`](virtual/cards/dial.js) is a complete one, and the types are in `@nexumplus/sdk/card`.

- One file, up to 1 MB, that the browser runs as it is: it can import nothing, and no other file of the folder is served.
  Write JavaScript with types in comments as the example does (`tsconfig.cards.json`), or build into one file.
- Its default export is a class extending `HTMLElement`, whose constructor takes nothing. Do not register it with
  `customElements`: the interface does.
- Everything comes through `context`, set before the element is in the page, then again at each change with a new object.
  Draw from it, and compare with `===` what is expensive to draw. What is in it must not be changed.
- `context.send` obeys the same rules as any control. Show a capability whose `access` has a `refusal`, disabled. When it
  rejects, show the `message` in the card, except with the code `cancelled`.
- Stop timers in `disconnectedCallback`; the element may come back in the page.
- Use a shadow root. The text colour and the font are inherited; `--nexum-accent`, `--nexum-muted`, `--nexum-outline` and
  `--nexum-raised` are the other colours. Red is for the general stop. The width depends on the screen: from 280 px.
- It runs with the rights of whoever is signed in. Never put a text in `innerHTML`, fetch nothing, and leave the rest of the
  page alone.
- If it cannot be loaded, or throws in its constructor or when it is given a `context`, the plain card takes its place.
- Browsers keep the file as long as the `version` of the manifest is the same: raise it with each change, or disable the
  cache in the tools of the browser while you work.

## Translations

Write every text in English in the code and the manifest. `translations/fr.json` gives how to say each one:

```json
{ "Channel {letter}": "Canal {letter}", "Battery": "Batterie", "This is not an Acme box": "Ce n’est pas un boîtier Acme" }
```

`{word}` stands for anything. This covers names, groups, options, titles, labels, descriptions, texts of cards, errors and reasons
to give up. A custom card says its own with `context.translate`. A missing text stays in English, and the name of a device is never translated. Texts state or name; they do
not explain. The codes of `TransportError` need no translation, unless you prefer other words.

## Tests

`@nexumplus/sdk/testing` has the hardware, `@nexumplus/core/testing` the real server around it:

```ts
const serial = new FakeSerial();
const port = serial.plug({ path: '/dev/ttyUSB0' }, answerLines((line) => (line === 'version' ? 'acme 1.2' : 'ok')));
const core = await startTestCore({ integrationsPath: INTEGRATIONS, hardware: { serial } });
await core.configure('acme', [{ port: '/dev/ttyUSB0' }]);
await vi.waitFor(() => expect(core.state('acme_box').available).toBe(true));
await core.send('acme_box', 'channel_a', 20);
await core.stop();
expect(port.written.at(-1)!.toString()).toBe('stop\n');
await core.close();
```

- `FakeSerial`: `plug`, `unplug` for a cable that is pulled; on a port, `written`, `send`, `peer`, `writeError`.
- `FakeBluetooth`: `add` a peripheral with its characteristics, `turnOff` the adapter; on a peripheral, `writes`,
  `onWrite`, `values`, `notify`, `lose` for a lost link, `isInRange`, `connectError`.
- `FakeAudio` stands for `audio`: `sounds` that were played, with what they held, and `outputs`, to ask one to play. With the real server,
  `FakeAudioSystem` of `@nexumplus/core/testing` is a machine with sound outputs: `startTestCore({ …, audio: { system } })`.
- `textsOf(manifest, descriptor, ...steps)` lists every text to translate: compare with the files, as `virtual` does.
- Worth a test for each integration: a device that does not answer, one that is not the right one, a link lost while
  something runs, the general stop with its bytes on the wire, and the values of a frame.

The fakes do what the documentation of a device says. Only the device tells whether it is true: until it has been
tried on one, say so in the documentation of the integration, not in its description.

## Publishing a community integration

It is installed from a release of its own public repository on GitHub, as one archive already built. The server
compiles nothing, runs no script and fetches no dependency.

```
manifest.json
dist/index.js            the code, in one or several files, with its dependencies inside
translations/fr.json     optional
cards/gauge.js           optional
README.md, LICENSE, NOTICE, THIRD-PARTY-NOTICES.md, CHANGELOG.md    optional
```

- **Bundle everything**, `@nexumplus/sdk` included, with the tool you prefer: ES modules, for Node 26. Only the modules
  of Node itself (`node:…`) can be imported. No compiled code (`.node`, `.so`, `.dll`).
- The SDK is not on npm: install the file `nexumplus-sdk-<version>.tgz` of a release of the server, as
  [its README](../packages/sdk/README.md) says.
- `id` must not be that of an official integration, and never changes. `official` counts for nothing.
- `version` is `1.4.0` or `1.4.0-beta.2`, in lower case. Raise it with each release: nobody is told of new code
  under the same number.

Then make the archive, which refuses what the server would refuse:

```sh
npx nexumplus-pack <folder of the integration> <where to write>
```

Create a release with:

| What | Value                                                                               |
| ---- | ----------------------------------------------------------------------------------- |
| Tag  | `v1.4.0`, or `1.4.0`: the `version` of the manifest                                 |
| File | `nexum-<id>-1.4.0.tar.gz`, as the helper names it. One archive of this kind, and any other file you like |
| Text | Shown as plain text to whoever installs it                                          |

Servers take the release GitHub calls the latest: drafts and pre-releases are never offered. Do not replace the
archive of a release: publish another version.

**Updates.** `parseEntry` of the new version must accept what the former one stored; if it throws, the update is
given up. When you change the shape of the data, read both and write the new one with `saveData`. All that an entry
started must end with its `signal`: the former code stays in memory until the server restarts.

People install it with `owner/name`. To be found in the store too, it has to be in the list: see
[docs/store-index.md](../docs/store-index.md).
