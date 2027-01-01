# Architecture

## Decisions

1. **Independent project**, one repository: core, interface, SDK and official integrations.
2. **Core and interface ship together.** The core serves the built interface: one port, one version number.
3. **The interface uses only the public API**, so any other client can do as much. REST and a plain WebSocket,
   under `/api/v1`, described by OpenAPI.
4. **Accounts and roles.** Local network only for 1.0, designed so that remote access can be added. Roles are
   data (role → permissions); code checks permissions, never role names.
5. **Everything that adds a device is an integration**, running inside the server process. Official ones ship
   with the server but are disabled by default, and a disabled integration is not loaded. The app recommends
   one when a matching device is discovered. Community ones come from a store (an index in a GitHub
   repository) or from a repository added by address. Integrations are pure JavaScript: the core provides
   Bluetooth, serial, USB and network access.
6. **Device model**: device, typed attributes, standard capabilities. Each capability has a sensitivity (none,
   low, high, critical). A device is added by the user, persists, and is shown as unavailable when
   unreachable. Its id is stable and readable (`coyote_living_room`).
7. **Safety**: a general stop that stops everything, best effort, reported per device as confirmed or not.
   Limits and link-loss behaviour are mandatory from sensitivity "high". What the general stop does to a lock
   is a setting of each lock: it opens by default, so that someone can always get free. A lock left closed
   can still be opened while everything is stopped, and stopping the server opens every lock whatever its
   setting. No capability gets a maximum active time that its device does not impose itself.
8. **Interface from integrations**: declarative JSON card blocks, or custom cards shipped as JavaScript.
   Dashboards are editable and saved on the server.
9. **Automations**: several run in parallel. Rules are stored as YAML, with a visual editor over the same data;
   JavaScript scripts for the rest. No block editor, no templating language. A running automation publishes
   its timeline: the action in progress with its duration, and the action to come. A random duration or value
   is drawn before its step starts, so what is shown is what will be used. Scripts take their waits and random
   draws from the automation API, which is what makes them visible. A button trigger starts nothing by itself:
   it names the start by hand.
10. **Sensor history and session log**, sampled and limited in time to spare the SD card.
11. **Installation**: one command, nothing compiled on the target (one prebuilt archive per architecture, Node
    included), a few questions in the terminal, the rest in the browser. No Docker for now.
12. **Performance**: send only values that changed, grouped, to clients that subscribed. Producers of live data
    run only while someone is subscribed. Heavy modules load on first use. No reflection-based serialization.
13. **Every client obeys the same rules, an MCP server included.** Rights and limits (which devices, which
    capabilities, how far) are checked by the core for whoever sends a command, never by the client. The MCP
    server sits on the same rules: an assistant sees and drives devices only within the rights and limits of
    the token it was given, and the log names that token behind each command. It is off until an
    administrator turns it on, and accepts an MCP token only (decision 16), never a session nor an API token.
    An assistant cannot release the general stop, write an automation, or change a device, a limit, a
    dashboard, a setting, an account, a token, an integration or the version of the server, and it cannot use
    what a device keeps for a person (decision 23). The general stop always wins over any client.
14. **The server updates itself**, required for 1.0. It checks for a new release, the interface shows that one
    is available with its notes, and an administrator installs it from the interface: nothing to type on the
    machine. The archive is verified before use, the data is backed up first, and if the new version does not
    start the previous one is put back. The installer therefore keeps versions side by side and the service
    starts whichever is current. Nothing is installed without an administrator asking, and never while a
    device is being driven. The check sends no data and can be turned off.
15. **The first visit is a guided setup**, in steps: language, administrator account, where sounds are heard,
    basic settings, then the integrations recommended for the devices found on the network and over
    Bluetooth. Each step after the account can be skipped and done later from the settings.
16. **Who may do what.** Three roles are provided (administrator, controller, viewer) and an administrator can
    create others by choosing permissions one by one. Besides its role, an account can be restricted: to the
    devices it is given, to a highest sensitivity, to its own ceilings on capabilities (never above the
    device's limit), and to an expiry date. An access token carries the same restrictions and a subset of its
    owner's permissions; it never exceeds its owner, whatever happens to that account later. A token holds
    only the permissions ticked when it was made, never none and never all by default, and is of one of two
    kinds for good. An API token is for a program: it works on the API, and may hold anything its owner
    holds that is not kept for a session, the release of the general stop included. An MCP token is for an
    assistant: it works on the MCP server and nowhere else, holds at most seeing and driving devices,
    stopping everything, starting automations and reading the log, and never releases the stop. A restricted
    account still sees every device and its state: it only cannot drive the others. The general stop is never
    restricted. Nobody can grant what they do not hold.
17. **Dashboards.** There is always at least one. The first shows every device by itself, a newly added one
    included, until someone edits it; from then on it holds what was put on it, and it can be made automatic
    again. Dashboards are common to all accounts, and one can be shown to some roles only: this keeps a
    screen simple, it is not a right, since every device stays visible elsewhere. Whoever may edit dashboards
    sees them all. Each account chooses the dashboard it opens on. A dashboard is made of sections, with an
    optional title, holding cards in an order, each normal or wide: no free placement, so that a phone needs
    no layout of its own. Cards are the device card, chosen controls of one or several devices, values of
    several devices, and the cards integrations bring (decision 8). A card only arranges: whatever it shows,
    a command goes through the same controls, rights, limits and confirmations. A custom JavaScript card
    runs in the page with the rights of whoever is signed in, which is the trust already given to its
    integration, running in the server; it is loaded only while its integration is enabled, and a card that
    fails gives way to the plain device card.
18. **How automations act.** An automation drives devices with the rights of whoever wrote it, not of whoever
    starts it: its owner is the account or token that last saved its content, so nobody can make another's
    rights run their own text. What the owner may do is read at each command: narrowed, expired or deleted,
    the automation follows at once. Starting one is a right of its own, and each automation says which roles
    may start it, since starting can do more than the starter could by hand. A command moved by hand while
    an automation drives it is taken back by the hand: the automation goes on but leaves that command alone
    until it is given back or the automation starts again. Scripts run apart from the server, with the
    automation API and nothing else (no files, no network, no process), and one that never ends blocks
    neither the server nor the general stop. The general stop ends every run and nothing starts while it is
    active; nothing resumes by itself afterwards, nor after a restart of the server. A dashboard card shows
    an automation, its action in progress and the one to come, and starts or stops it.
19. **The store.** One page lists every integration: the official ones, which come with the server and change
    only with it, and the community ones, which the store installs, updates and removes. The list is a file in
    a GitHub repository; a community integration that is not in it is added by the address of its GitHub
    repository. Listed means accepted in the list, not audited: a community integration runs inside the
    server with all its rights, and the interface says so before installing. Installing, updating and
    removing are one right of their own, held by the administrator alone at first, used from a session and
    never with an access token, after a confirmation that shows the repository, the version and what the
    integration asks for. An integration comes as one archive already built, taken from a release of its
    repository: nothing is compiled or fetched for it on the server. It is kept with the data, not with the
    program, each version in its own folder so that the previous one can come back. The server asks GitHub
    once a day whether installed ones have a newer version, which can be turned off, and shows a notice:
    nothing installs by itself. It sends GitHub nothing that names the server or its accounts. A removed
    integration leaves its devices known and unavailable, as a disabled one does. Airbox is the first
    community integration, written after the store.
20. **The log and the history.** The log keeps two things: the commands sent to devices, each with the
    account, the access token or the automation behind it, and the refused ones with the reason; and the
    life of automations (started and by whom, stopped, ended, failed, a command taken back by hand).
    Commands that follow each other on one capability from one author are one line. Connections, changes to
    accounts and the life of devices are not kept. The history keeps, as curves over time, what devices
    measure (numeric attributes) and the level of each capability. Both are on from the installation, kept 30
    days unless set otherwise, and can be turned off or erased at any moment. They are sampled and written in
    groups, in a file of their own, bounded in size, so that the SD card and the main data are spared, and
    recording never makes a device work when nobody looks. Reading them is a right of its own, held by the
    administrator alone at first and grantable to a role; whoever holds it reads everything. Changing the
    settings and erasing are another right, the administrator's, used from a session and never with an access
    token: nothing that acts through a token can remove its own traces.
21. **The release.** A version is made by GitHub Actions when a tag is pushed: one archive for the Raspberry
    Pi (arm64) and one for a PC (x64), each with Node inside, nothing to compile or fetch on the target, their
    SHA-256, the installer and the SDK. The repository is public: the installer and the server download
    without an account. The installer is one command, written in English, asks few questions, and asks the
    port with 80 as the default. Versions sit side by side under the installation folder, the data elsewhere;
    the service starts the current one, and when a version just installed does not start, the previous one
    comes back with the data as it was before. Installing a version from the interface is a right of its own,
    the administrator's, used from a session and never with an access token. Nothing is taken over from an old
    SlvCtrl+ installation: devices are added again, and a page of the documentation tells how to move. The SDK
    is frozen with 1.0 and comes as an archive with each version, not through npm. The documentation lives in
    a repository of its own.
22. **People choose where sounds are heard, never the integration that makes them.** An output is a sound
    output of the server, a browser or an app where someone turned sound on, or a speaker brought by an
    integration. There is a default for the server and a choice for each device that makes sound: one output,
    several, or every connected browser and app. The default is asked in the guided setup, then changed in
    the settings, where a test sound can be played. Several sounds play at once on different outputs, never
    two on one: a new sound takes the place of what its outputs play. Outputs are not kept in time with each
    other. The general stop ends every sound on every output, and none starts while it is active. No
    integration for a brand of speakers ships with 1.0: the SDK lets one be written.
23. **What only a person may do.** An integration can keep a capability for a person (`isPersonOnly`), such
    as re-arming a device after its emergency stop. A signed-in person may send it, and an API token, which
    stands for a program its owner wrote and answers for. What acts by itself is refused whatever its rights:
    an automation, a pattern, an assistant. The server never sends it either, at a stop or on connection.
    Nothing re-arms by itself after a general stop.
24. **Blueprints.** An automation, or a block of actions, can be written with inputs and shared. A blueprint is
    rules only, never a script. It comes from a text, a file or an address on GitHub; the server reads it
    from nowhere else, and only when someone asks. What is made from it stays linked: it keeps the inputs,
    not a copy, until someone detaches it. Nothing updates by itself: a new version is shown with what it
    changes, and taking it is a save of every automation that uses it, with the rights of whoever takes it. A
    blueprint gives no right, and never accepts a critical control: the person who uses it does, control by
    control.
25. **Name on the network.** The interface opens at `http://nexum.local` on every installation. The server
    announces that name itself over mDNS, without needing avahi and without touching the machine's own name.
    A name that leads to another machine is left to it: the next server is `nexum-2.local`, up to `nexum-9`,
    and keeps that name from one start to the next. Only the name held is accepted in requests. Nothing is
    announced when the server listens only to its own machine, or when the setting is off. IPv4 only, as the
    server listens.

## What exists

| Folder          | Content                                                                       |
| --------------- | ----------------------------------------------------------------------------- |
| `packages/core` | The server: Fastify, TypeBox schemas, SQLite, `ws`                            |
| `packages/app`  | The interface: Vue 3, Vuetify, Pinia, vue-router, vue-i18n                    |
| `packages/sdk`  | What an integration is written against: types, helpers, and fakes for tests   |
| `integrations`  | One folder per official integration                                          |

Source runs directly on Node 26 in development (type stripping), so only erasable TypeScript syntax is used.
The interface imports *types* and input limits from `@nexumplus/core`, never server code. Imports of
`@nexumplus/sdk` resolve to its source under the `development` condition (`npm run dev`, tests) and to `dist`
otherwise; types always come from the source, so that checks need no build.

### API conventions

- Every route has TypeBox schemas, used to validate, to serialize and to produce `/api/v1/openapi.json`.
  A field missing from the response schema is never sent. Unknown or wrongly typed input is refused.
- Errors are `{ "error": { "code", "message" } }`. Clients rely on `code`; `message` is for developers. With
  `command_refused`, `message` is a text of the integration, to translate and show, and `refusal` gives the
  `integration` and its own `code`. `path`, a JSON pointer, tells which part of a body is wrong where that is not
  obvious (layouts, roles of a dashboard). `problems` lists everything wrong in an automation. `blockers` goes with
  `device_in_use`, and `version` with `too_old`: see "Versions and updates".
- Every route declares `config.access`: `public`, `signed-in` (the caller's own account) or a permission.
  Registering a route without it throws, so the server does not start. The description exposes it as `x-access`,
  and `x-session-only` for what an access token can never do (`token_not_allowed`). `x-token-only` is the opposite: a
  session is not looked at, and its value is the kind of token accepted (`config.token`, `mcp` for `/mcp`).

### Accounts

Permissions: `users.manage`, `system.view`, `system.manage`, `devices.view`, `devices.control`,
`devices.configure`, `integrations.manage`, `integrations.install`, `automations.manage`, `automations.start`, `dashboards.edit`,
`safety.stop`, `safety.release`, `history.view`, `history.manage`, `system.update`.

| Role         | Permissions                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `admin`      | all                                                                                                                        |
| `controller` | `system.view`, `devices.view`, `devices.control`, `automations.manage`, `automations.start`, `dashboards.edit`, `safety.stop`, `safety.release` |
| `viewer`     | `system.view`, `devices.view`, `safety.stop`                                                                               |

These three cannot be changed (`provided_role`), so that a migration can grant them a new permission. Others are
made with `/roles`.

**Access tokens** have a kind, chosen when they are made and for good. The guard and the gateway check it (`requireTokenKind`):

| `kind` | Accepted by                | Refused elsewhere with  | May hold                                                                                      |
| ------ | -------------------------- | ----------------------- | --------------------------------------------------------------------------------------------- |
| `api`  | the REST API, the WebSocket | `api_token_not_for_mcp` | what its owner holds, `safety.release` included                                               |
| `mcp`  | `/mcp`                     | `mcp_token_only`        | `MCP_PERMISSIONS`: `devices.view`, `devices.control`, `safety.stop`, `automations.start`, `history.view` |

- Both refusals are a 403. Over the WebSocket, `mcp_token_only` is the answer to `auth`, and the connection closes (`4401`).
- A token is made with an explicit list of one permission at least, and keeps one at least when it is changed. An MCP token given another one
  is refused (`permission_not_for_mcp`, 400), and `rightsOfToken` filters again at each use: a stored row cannot give it more, the release of
  the general stop above all.
- Migration 13 made every earlier token an API token, and froze the list of those that had "all the permissions of the owner".

**Restrictions** (`access/restrictions.ts`) belong to an account and to an access token, each optional: `devices`,
`maxSensitivity`, `ceilings` (one `max` per device and capability) and `expiresAt`.

- What a token gives is computed at each use: its own rights within those its owner has at that moment. It never
  gives `users.manage`, `integrations.install`, `system.update` nor `history.manage`, and never reaches a route marked `session`.
- `access/command-rights.ts` holds every rule about devices. `refusalFor` says whether someone may drive a
  capability, `ceilingFor` how far, with the source of the ceiling (`device`, `account`, `token`),
  `requireConfigurable` whether they may change a device. Seeing is never restricted, nor is the general stop.
- An empty list of devices is none, not all: a removed device leaves the list. A ceiling never prevents the safe value.
- A ceiling outlives what it names: once its device is removed, or no longer described with this capability as a number, it is
  `dormant`, and applies again if they come back (the same device added again gets its id back). It is accepted
  when sent back, may be lowered, and is forgotten when left out of the list, except by someone who has it
  themselves: theirs always goes along to the accounts and tokens they create or change.
- `devices.configure` applies to the given devices only. So do disabling an integration and reloading or removing an
  entry, which would be other ways of removing a device. Adjusting a capability above one's sensitivity, or giving
  it a safe value above one's ceiling, is refused: either would be a way around.
- **Nobody grants what they do not hold** (`exceeds_own_rights`): `isWithin` compares permissions, restrictions and
  expiry. An account or a role that holds more than the caller cannot be changed in any way, since setting
  a password would be enough to become it. Restrictions and expiry that are not said on creation are copied from the caller; the permissions of
  a token never are.
- One active account at least holds `users.manage` without expiry, and one everything without restriction as long
  as there is one (`last_administrator`): otherwise nobody could ever grant the rest again.
- **Changes apply at once.** `Auth` is what someone may do at one moment. `Accounts.onAccessChange` says when to
  renew it, expiry included (one timer, checked every minute at least because the clock of a Raspberry Pi may
  jump). `Commands` renews it for each command, the guard once a body has arrived, the gateway on each change.
- A pattern or a rise ends at the safe value when whoever started it may no longer do so, or when the session or token they
  used ends. A new ceiling lowers it.

- Passwords: scrypt (N=2^15, r=8, p=3), one salt per user, cost stored with the hash.
- Session and access tokens: 256 random bits, stored as SHA-256. They are looked up by hash, so the secret is
  never compared. A token in a URL is ignored.
- Browsers use the `nexum_session` cookie (HttpOnly, SameSite=Strict, 30 days renewed by use; Secure over HTTPS).
  Other clients send `Authorization: Bearer <access token>`.
- A state-changing request that relies on the cookie must carry an `Origin` equal to `Host`. A foreign `Origin`
  is refused on public routes too. A reverse proxy must therefore preserve `Host`.
- `Host` must be a name the server has: an IP address, `localhost`, the machine's name, that name with
  `.local`, a name listed in `NEXUM_ALLOWED_HOSTS`, or the name it holds on the network at that moment (see
  [Name on the network](#name-on-the-network)): never every `nexum-N.local`, which may be other machines. Anything else is refused (`unknown_host`) on every
  address, WebSocket included. Without this, a page could point its own name at the server (DNS rebinding) and
  pass the `Origin` check, which is enough to create the first administrator on a fresh install.
- Plain HTTP while the server is only reachable on the local network. HTTPS comes with remote access, and is
  then required.
- Sign-in: 5 attempts per account and address, 30 per address, in 5 minutes, counted before verification.
- An expired account loses its sessions; its tokens are refused (`account_expired`) and work again if it is renewed.
- Resetting a user's password ends their sessions and revokes their access tokens. Changing your own ends your
  other sessions and keeps access tokens.

### WebSocket (`/api/v1/ws`)

A browser is authenticated by its cookie, if `Origin` matches. Another client sends an `auth` message first,
within 5 seconds. A foreign `Origin` is refused with 403.

```
client  { id?, type: "auth", token }
        { id?, type: "subscribe" | "unsubscribe", topic }
        { id?, type: "command", device, capability, value?, durationMs? }
        { id?, type: "pattern", device, capability, pattern }
        { id?, type: "end_pattern", device, capability }
        { id?, type: "stop" | "release" }
        { id?, type: "audio_on", client, name, ready }
        { id?, type: "audio_off" }
        { id?, type: "audio_report", stream, state: "started" | "ended" | "failed", reason?: "blocked" | "failed" }
        { id?, type: "ping" }
server  { id?, type: "result", ok: true, command?, pattern?, safety?, audio? }
        { id?, type: "result", ok: false, error: { code, message, refusal? } }
        { type: "snapshot", topic, state }
        { type: "patch", topic, changes, removed }
        { type: "closed", topic }
        { type: "identity", identity }
        { type: "server", version }
        { type: "audio_play", stream, url }
        { type: "audio_stop", stream }
        { type: "audio_client", client, name }
        { type: "audio_off" }
```

A successful `subscribe` is answered by its result, then the snapshot, then patches. `id` is any string or
number chosen by the client. Close codes: `4401` not or no longer authenticated (check
`GET /auth/me`, reconnect if it succeeds); `1001` server stopping. The server pings every 30 seconds and drops
clients that do not answer, or that have more than 1 MiB waiting.

`command`, `pattern`, `end_pattern`, `stop` and `release` do exactly what their REST routes do, and their result
carries the same body (`command`, `pattern`, `safety`). A message holds 256 KB at most, like a request. It arrives when the work is done, so results may come back in another order than the
messages. `closed` ends a subscription whose subject is gone (a device removed, or its integration disabled) or
whose permission the caller lost. `identity` is sent by itself when what the caller may do changes, with what
`GET /auth/me` now answers. `server` is the first message to a client that is known, right after the result of `auth` if it sent one:
a page that hears of another version than before has to be loaded again. The messages about sound are under [Audio](#audio).

### Live state

A topic is a flat set of values (string, number, boolean, null) with the permission needed to subscribe.
`StateStore` compares with what subscribers were last sent, so a value that changes and comes back sends nothing.
A topic sends at most one patch per interval (100 ms by default); after a quiet period the first change leaves
at once. A topic may have a producer: started by the first subscriber, stopped after the last, and its values
are then forgotten unless `retain` is set.

| Topic         | Needs                 | Keys                                                                    |
| ------------- | --------------------- | ----------------------------------------------------------------------- |
| `system/health` | `system.view`       | `cpuPercent`, `memoryUsed`, `memoryTotal`, `processRss` (bytes), `uptime` (seconds) |
| `devices`     | `devices.view`        | `<id>.name`, `<id>.available`, `<id>.active` (something is away from its safe value) |
| `device/<id>` | `devices.view`        | `name`, `available`, `revision`, `attribute.<key>`, `capability.<key>`, `limit.<key>.max`, `limit.<key>.maxRise`, `pattern.<key>`: `once`, `loop`; `kept.<key>`; `sound.<output>`: `starting`, `playing`, `unavailable`, `blocked`, `failed` |
| `audio`       | `devices.view`        | `<output>.kind` (`server`, `client`, `integration`), `.name`, `.available`, `.integration`; `default.<target>`: true for each; `defaultChosen` |
| `safety`      | `safety.stop`         | `active`, `stoppedAt`, `stoppedById`, `stoppedByName`, `device.<id>`: `pending`, `confirmed`, `unconfirmed`, `not_sent`; `kept.<id>.<capability>`: the value it was left with |
| `access`      | `devices.view`        | What this caller may do: `<id>.configure`; `<id>.<capability>.refusal`: null, `forbidden`, `device_not_allowed`, `sensitivity_too_high`; `<id>.<capability>.max` and `.maxFrom`: the highest value they get, and whose ceiling it is |
| `dashboards`  | `devices.view`        | The dashboards this caller sees: `opens`, the id of the one to open on, or null; `<id>.name`, `<id>.icon`, `<id>.order`, `<id>.roles` (null: everyone, otherwise ids separated by spaces), `<id>.automatic`, `<id>.revision` |
| `automations` | `devices.view`        | `<id>.name`, `.icon`, `.order`, `.kind` (`rules`, `script`), `.enabled`, `.running`, `.revision`; `.startRefusal`: why this caller may not start it, or null |
| `automation/<id>` | `devices.view`    | Its timeline: see below |
| `discovery`   | `integrations.manage` | `scanner.<source>`: `scanning`, `failed`; `item.<id>.source`, `.name`, `.status`: `new`, `configured`, `ignored`; `item.<id>.claim.<integration>`: whether it is enabled |
| `store`       | `integrations.manage` | `updates` (how many), `checking`, `checkedAt`, `automaticCheck`, `rateLimitedUntil`, `index.state`, `index.readAt`, `revision`; `download.repository`, `.received`, `.total` (bytes); `item.<id>.source`, `.version`, `.enabled`, `.available`, `.update`, `.previous`, `.broken`, `.failed`, `.operation` |
| `system/update` | `system.view`       | `version`, `installation`, `available`, `next`, `obstacle`, `previous`, `checking`, `checkedAt`, `checkError`, `automaticCheck`, `rateLimitedUntil`, `step`, `target`, `download.received`, `download.total`, `settling`, `outcome.result`, `.version`, `.at`, `.read`. Flat: the rest is in `GET /system/update` |
| `log`         | `history.view`        | `recording`, `problem`, `revision`; `line.<id>.<field>` for the last 30 lines, with the fields of `GET /log` that are not null: see [Log and history](#log-and-history) |

Ids and keys contain no dot. A value nobody knows is null: everything about a device that cannot be reached, for
example. `access`, `dashboards` and `automations` are the only topics that differ between callers: each connection has its own
(`realtime/personal-topics.ts`), brought up to date at once when the rights of the caller change. An action has no `capability.<key>`. `limit.*` is the limit in force, the lowest of all; `maxRise` is
null when the rise is free. `pattern.<key>` is only there while a pattern plays. `kept.<key>`, for a lock, is whether
a general stop leaves it as it is. `sound.<output>` is there while a sound plays, and stays when it failed until the next one. When `revision` changes, the description has to be read again,
or the dashboard, or the list of the store. Health is collected
every second, attributes that must be polled are read, and scanners run, only while someone is subscribed.

The timeline of an automation, `automation/<id>`, keeps the last run until the next one:

| Keys                                             | Meaning                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------ |
| `running`, `run`, `startedAt`, `startedBy`, `startedByName` | `startedBy`: `user`, `trigger` (the name is then `/triggers/0`) or `automation` |
| `result`, `endedAt`, `errorCode`, `errorMessage`, `errorPlace` | How the last run ended; null while it runs                  |
| `lane.<n>.now.*`, `lane.<n>.next.*`              | The action in progress and the one to come, of each branch running at once; `n` from 1. Only the keys that mean something are there |
| … `kind`, `path`, `note`, `target`, `value`, `applied` | `kind`: the key of the action, `decision`, or `announced` by a script. `applied`: what the limits will leave of the value |
| … `durationMs`, `startedAt`                      | Known before it starts. For `wait_until`, the longest                    |
| … `drawn`, `skipped`, `pass`, `passes`           | Something was drawn; it writes nothing; which turn of the innermost repetition, out of how many when known |
| `drawn`                                          | What a script last drew, separated by spaces                             |
| `taken.<device>.<capability>.kind`, `.name`      | What it no longer writes to, and who took it: `user`, `token`, `automation` |
| `took.<device>.<capability>.kind`, `.name`       | What it took from another automation                                     |
| `log.<number>.at`, `.level`, `.code`, `.text`, `.target` | The last 20 lines                                                |

A client computes how far an action is from `startedAt` and `durationMs`: nothing is sent while it lasts. With `skipped`, the action lasts all the same.

### Devices

A device has an id derived from its name when it is added (`coyote_living_room`, then `_2`…). The id is never
given to another device, even after a removal; the same device added again under the same name gets it back. The
description given by the integration is stored, so the device is known, unavailable, from the start of the server.

Attributes are read: `number`, `boolean`, `text`, `choice`, each with a role. Capabilities are driven:

| Kind       | Value                                        | Also declares                          |
| ---------- | -------------------------------------------- | -------------------------------------- |
| `level`    | number, an intensity; signed for a direction | `min`, `max`, `step`, `unit`           |
| `position` | number to reach over `durationMs`            | the same, and the range of `duration`  |
| `number`   | number, a setting such as a frequency        | `min`, `max`, `step`, `unit`           |
| `toggle`   | boolean                                      |                                        |
| `choice`   | one of its options                           | `options`                              |
| `text`     | text to show or say                          | `maxLength`                            |
| `action`   | none; happens once, possibly for `durationMs` | optionally the range of `duration`    |

- Each has a **role** (the list is in `packages/sdk/src/device.ts`), an optional `group` ("Channel A") and an
  optional `when`: it only has an effect in some modes.
- `safeValue` is what a stop sends. Null means that nothing has to be sent, on connection either.
- From the sensitivity `high`, a device is refused unless the capability states `linkLoss` (`stops`, `keeps`,
  `unknown`) and its limits: `limits.max` for a number, `limits.maxActiveMs` otherwise (null when none is
  needed). Without a safe value, its driver must also provide `stop()`.
- Limits are enforced by the core: `max`, `maxRise` (levels, per second) and `maxActiveMs` (longest time away
  from the safe value, after which it goes back by itself). A user with `devices.configure` may set a lower
  `max` and `maxRise`. An `initialLimit` is written as that limit when the capability is first described with it, once:
  it can then be raised up to `limits.max`, or removed. A driver with a ceiling of its own is told the one in force
  (`setCeilings`). A ceiling holds in both directions on a signed range. Lowering is never slowed down.
- A device that comes back is not sent its previous values. What it does not report is brought to its safe
  value, unless it does so itself when the link is lost.
- For a capability that declares `isAdjustable`, `PUT /devices/:id/adjustments/:capability` (`devices.configure`) sets
  another safe value or sensitivity. The stored description stays the one of the integration; everything else, the
  API included, only sees the values in force. A choice that no longer suits a new description is not applied.
- A capability that declares `isPersonOnly` (SDK 1.1) is for what no program may do by itself, such as re-arming after an emergency stop.
  See "Commands" for who is refused. Its `safeValue` is null, so that nothing the server does by itself ever sends it: a stop, its release, a
  reconnection, the end of an automation. It goes with neither `pattern` (nor another's `with`), `isStopOptional` nor `isAdjustable`.
- `access` in the description says what the caller may do with the device, so that no client computes it.

- `cards` in the description lists what a dashboard can show the device with besides the plain card: see below.

### Dashboards

`dashboards/dashboards.ts`. A dashboard only arranges: nothing about rights, limits or commands depends on it.

| Route                                    | Needs             |                                                                  |
| ---------------------------------------- | ----------------- | ---------------------------------------------------------------- |
| `GET /dashboards`, `GET /dashboards/:id` | `devices.view`    | Those shown to the caller; the second with `sections`, what to draw |
| `POST /dashboards`                       | `dashboards.edit` | `name`, `icon`, `roles`, `copyOf`; empty unless it is a copy     |
| `PATCH /dashboards/:id`                  | `dashboards.edit` | `name`, `icon`, `roles`                                          |
| `PUT /dashboards/:id/layout`             | `dashboards.edit` | `revision`, `sections`; null makes it automatic                  |
| `PUT /dashboards/order`                  | `dashboards.edit` | `order`: every id, once                                          |
| `DELETE /dashboards/:id`                 | `dashboards.edit` | Never the last one (`last_dashboard`)                            |
| `GET /dashboard-roles`                   | `dashboards.edit` | Ids and names of the roles, which `/roles` keeps for `users.manage` |
| `GET`, `PUT /auth/opening-dashboard`     | `devices.view`    | `chosen` by the account, and the one it `opens` on. Changed from a session only |

```
sections: [{ title?, cards: [card] }]
card      { size: "normal" | "wide", type: "device", device }
          { size, type: "controls", title?, items: [{ device, capability }] }
          { size, type: "values", title?, items: [{ device, attribute }] }
          { size, type: "integration", device, card, config? }
          { size, type: "automation", automation }
```

- Whoever changes dashboards also needs `devices.view`, since every answer shows devices.
- An **automatic** dashboard stores no layout: the server makes one at each reading, a single section with one card per
  device of an enabled integration. The migration creates the first, `home`, whose `name` is null until someone names
  it, so that each client says it in its language.
- **Who sees it** depends on `roles`, a list of role ids or null for everyone. An empty list leaves only those who hold
  `dashboards.edit`, who see them all; a role that is deleted leaves the list, which never comes to mean everyone. This
  is no right, so an access token without `dashboards.edit` still sees what its owner sees. A dashboard that is not
  shown to someone does not exist for them (`unknown_dashboard`). Someone may see none: `opens` is then null.
- The **revision** is a digest of what is to be drawn, missing things included. Replacing a layout names the one it was edited from and
  is refused if it is no longer there (`layout_changed`): someone else changed it, or a device came or went. A new
  name, icon or role does not count. It means the same after a restart, unlike that of a device.
- **What is named must exist** when it is added (`unknown_device`, `unknown_capability`, `unknown_attribute`,
  `unknown_card`, `unknown_automation`), a device hidden with its integration included. What the layout already named may stay, whatever
  became of it. At each reading, `missing` on a device card, an integration card or an item is null, `device` (removed),
  `integration` (disabled), `capability`, `attribute` or `card`; on an automation card, null or `automation`. Nothing is removed by itself, and it works again when
  the thing returns: a device added again gets its id back. `missing` is ignored when it is sent back.
- Limits are in `api/limits.ts`: 50 dashboards, 50 sections, 200 cards per section and 500 in all, 64 items per card,
  8 KB per `config`. An automatic layout has none.
- The account keeps its choice of an opening dashboard while it cannot see it, and loses it when it is deleted.

### Cards from integrations

A device description lists `cards`, so they follow the actual device, are stored and have its `revision`. A change of
cards alone disturbs nothing under way. Dashboards name one by the id of the device and the key of the card.

- **Made of blocks** (`packages/sdk/src/blocks.ts`): `group`, `capabilities` in a row or a column, `attributes`,
  `heading`, `text`. Only data: an unknown key or block, or a capability the device does not have, makes the description
  refused. Texts are translated like the others.
- **Custom**: the manifest declares its key, its name and one JavaScript file, and the description lists its key. The API
  gives the address of the file as `module`: `GET /integrations/:id/cards/:card?version=`.
- That route needs `devices.view` and an enabled integration (`integration_disabled`). It finds the file by the key of
  the manifest, never by a path of the request; a link anywhere below the folder, a file above 1 MB or a missing
  one gives `card_file_missing`. With the present version the browser keeps it for good, so a client must rely on
  `module` of the description, and not load a card whose device is hidden.
- The Content-Security-Policy of the interface needs nothing for it: `default-src 'self'` lets a module of this server
  load, and neither inline code, `eval` nor another origin.
- `packages/sdk/src/card.ts` is the contract between such a module and the interface: a class extending `HTMLElement`,
  given a `context` with the device, its live state, what the caller may do, the config, the language, `translate` and
  `send`. The interface registers it once per address under a tag of its own, sets `context` once it has everything
  and before the element is in the page, then a new one at each change. It also sets `--nexum-accent`, `--nexum-muted`,
  `--nexum-outline` and `--nexum-raised` on the element. `send` goes through the controls of the interface, confirmation included.

### Commands

`Commands.execute` is the only way to drive a device, and `refusalFor` (`access/command-rights.ts`) the only
place that decides whether a caller may. The `devices.control` that
the route declares is a first, coarser gate.

A capability marked `isPersonOnly` is accepted from a session and from an API token, within their rights like any other. It is refused with
`person_only` (403, and a line of the log) to what acts by itself, whatever its rights (`programRefusalFor`): a run of an automation, whatever
comes through the MCP endpoint, and a pattern whoever starts it. `Commands` is told which program asks (`ProgramOrigin`). In the interface, the editor
of automations does not offer it, and a custom card that sends it always has the person asked first, as the card is a program too.

Checks, in order: device, capability, right, general stop, value, availability. A value outside the declared
range is refused; one above a limit is lowered, and the answer gives `requested`, `applied`, `limited` and `limitedBy`. The
answer comes once the command has left: `confirmed`, `sent` (the device does not acknowledge), `ramping`
(rising to `applied`), or `superseded`. One value per capability waits at most: a later one replaces it.
A capability whose command got no answer in 5 seconds has an unknown value. `ramping` is answered once the first step
has left, or after 2 seconds. A driver that throws a `CommandRefusal` gives `command_refused` (409); any other failure
gives `delivery_failed`. A value the device reports while a command is on its way wins over the one sent, and
`override` also forgets what was under way, except a command that asks for less.

`onAccepted` publishes each accepted command with the user, the access token if any, the value asked and the
value applied, whose ceiling lowered it, and the automation if it comes from one. `observe` is for the log alone: it is also
told of what is refused, of what fails after it was accepted, and of who asked, with names.

### Patterns

A pattern is played by the core on a `level` or a `position`: `POST /devices/:id/patterns`, ended by
`DELETE /devices/:id/patterns/:capability`, or the WebSocket messages. `Commands.play` makes the same checks as a
command, and `onAccepted` publishes it once, with its number of points and whether it loops.

```
{ points: [{ atMs, value, with?: { frequency: 80 } }], durationMs?, loop?, interpolation?: "linear" | "step" }
```

- 5,000 points at most. Between two points the value goes in a straight line, or stays until the next one with
  `step`. "From 10 to 40 in 30 s, hold 10 s, repeat" is three points: 10 at 0, 40 at 30,000, 40 at 40,000, `loop`.
- One pattern per capability. A later pattern or command replaces it. A general stop, the loss of the device, a new
  description, the time limit of the capability and the end of the entry all end it. Ending it by request leads to
  the safe value; a pattern of a level that ends by itself holds its last value.
- Every point obeys the limits in force when it is sent, the ceilings of whoever started it and `maxRise` included, and so do the values of `with`.
- What a device takes at once is declared by its integration (`PatternSupport`): frames of so many points, given to
  `play` of the driver. Without it, ordinary commands are sent when the value changes, every 100 ms for a level (or
  the shortest interval the device allows, when that is longer), and one per move for a position.
- Moments are computed from the start of the pattern, so that delays never add up. A device that is late misses
  frames; it is never sent them in a burst. Two capabilities fed in frames of the same length are in step. Three
  failures in a row end the pattern at the safe value. There is no timer while nothing plays.

### General stop

- `POST /safety/stop` ends what is being sent, then stops all devices in parallel, those believed unreachable
  included: `stop()` of the driver if it has one, otherwise or if it fails the safe values. 1.5 seconds each.
- Outcomes: `confirmed` by the device; `unconfirmed`: sent, or no answer; `not_sent`: refused or unreachable.
- A capability that declares `isStopOptional`, reserved for the role `lock`, may be left as it is: `PUT
  /devices/:id/general-stop/:capability` with `keep` (`devices.configure`). It is stored, and false by default. The
  outcome of the device does not depend on it; `kept` gives such a lock and its value, null when nobody knows it.
  This is only for the general stop: the lock still opens in the other cases below.
- Until `POST /safety/release` (`safety.release`) every command is refused (`general_stop_active`), across restarts. A device that
  comes back meanwhile is stopped, and its outcome updated. One command is let through: the safe value of a lock in
  `kept`, with the usual rights. Once applied, the lock leaves `kept`; nothing else resumes.
- Devices are also made safe, without a general stop, when the server stops (or fails on an unexpected error),
  when an integration is disabled and when an entry is reloaded or removed.
- It ends every sound on every output, and none starts before the release.
- An integration that blocks the event loop blocks the stop with it: they share the process.

### Automations

`packages/core/src/automations`. An automation is a text, a name, and an owner. `automations.ts` keeps them and decides who may do
what, `run.ts` is one execution, `timeline.ts` what is shown of it.

| Route                              | Needs                |                                                                         |
| ---------------------------------- | -------------------- | ----------------------------------------------------------------------- |
| `GET /automations`, `GET /automations/:id` | `devices.view` | The second with `text`, `content` and `problems`, null without `automations.manage` |
| `POST /automations`                | `automations.manage` | `name`, `icon`, `enabled`, `starters`, and `text` or `content`          |
| `PUT /automations/:id/content`     | `automations.manage` | `revision`, and `text` or `content`. The caller becomes the owner       |
| `PATCH /automations/:id`           | `automations.manage` | `name`, `icon`, `enabled`, `starters`. The owner stays                  |
| `DELETE /automations/:id`          | `automations.manage` |                                                                         |
| `POST /automation-check`           | `automations.manage` | What saving would say, and the text turned into content or back. Saves and runs nothing. With `content`, `base` is the text it is written into, when that is not the saved one |
| `GET /automation-roles`            | `automations.manage` | Ids and names of the roles, for `starters`                              |
| `POST /automations/:id/detach`      | `automations.manage` | `revision`. What its blueprints say becomes its own text: a save like any other |
| `POST /automations/:id/start`      | `automations.start`  | `revision` if what it does was confirmed                                |
| `POST /automations/:id/give-back`  | `automations.start`  | `device`, `capability`                                                  |
| `POST /automations/:id/stop`       | signed in            | With `automations.start`, `automations.manage` or `safety.stop`         |
| `GET /automations/:id/state`, `/log` | `devices.view`     | The present of the live topic; the last 100 lines, kept in memory       |

**Whose rights**

- The owner is the account or the access token that last saved the content, the same text included. `Accounts.actFor` gives what
  they may do at the moment, and is asked for each command: one refused ends the run, a ceiling lowers it. When rights
  change, what a run has already set is looked at again at once. An owner that is gone, disabled or expired leaves an automation
  that cannot start (`owner_unavailable`) until someone saves it. A token that is revoked never becomes its account.
- The owner needs `devices.view` and `devices.control`, not `automations.manage`: taking that away leaves what was
  written running.
- `starters` lists roles among those that hold `automations.start`; null is all of them. Nobody is above the list, the owner
  included. Letting more roles start it, or enabling one that one may not start, needs everything its owner may do
  with devices (`exceeds_own_rights`). Triggers do not depend on the list.
- Saving content requires that whoever saves may drive all it uses. Its revision changes at each save, and saving, disabling or deleting stops it.

**Commands** go through `Commands` with a `CommandOrigin`, which only says which run they come from: nothing is checked less.
Any accepted command of another origin on a capability the automation may drive **takes** it: its actions on it are skipped,
lasting what they would have, until it is given back or the automation starts again. Another automation takes only what this
one has already set, so that the last to write has it. What moves on the device itself (a knob) takes nothing.
A companion of a pattern (`with`) that is taken leaves the pattern going without it.

**How a run ends**: `result` in the topic.

| Result           | When                                                                                | What it had set            |
| ---------------- | ----------------------------------------------------------------------------------- | -------------------------- |
| `completed`      | After the last action, or `finish`                                                  | Stays, a looped pattern included; `finish: safe` returns it to safety |
| `stopped`        | By a person or another automation, or content saved, disabled, deleted              | Returns to safety          |
| `failed`         | A command refused or not delivered, a device lost, the owner gone, a script in error | Returns to safety          |
| `restarted`      | Started again with `when_running: restart`                                          | Kept by the next run, patterns ended |
| `general_stop`, `server_stopping` | Nothing starts afterwards by itself; triggers stay armed           | Left to the stop           |

"Returns to safety" leaves alone what was taken, what has no safe value, and a lock set to stay closed at a general stop
(a line of the log says so). Any other lock opens. `errorCode`, `errorMessage` and `errorPlace` tell why it failed: a pointer into the content,
or `line 12` of the text for a script. `optional: true` on an action makes the run go on without it.

**Critical capabilities**: `confirm` lists those it may move away from their safe value, for a client to ask once before starting; the
server does not require it, as for any command. Nothing but a person starts such an automation, unless its author wrote
`allow_critical_unattended: true`, or a list of controls (`[box.lock]`), which accepts those and no other.

**What only a person may do** (`isPersonOnly`) is an error of the content (`person_only`), so it is not saved, whatever the rights of the author and
even with `optional`. It is checked again at each start and at each command, as a device may be described otherwise since. Its value may still be looked at.

**No time limit**: an automation runs for as long as its author wrote. What protects the server is a pace (50 actions at once, then
20 per second), one second between starts nobody asked for by hand, and the counts of `AUTOMATION_LIMITS` in `api/limits.ts`: 100 automations, 20
running, 4 of them scripts, 64 KB of text, 500 actions, 8 deep.

#### Rules

YAML read by `yaml` (loaded on first use), without anchors, aliases or tags, and strictly: an unknown key is an error. The content is the same keys and values as JSON.
Content that is sent instead of a text is written into the present text, whose comments stay where nothing changed. A problem has a
`severity`, a `code`, a `path` into the content and a `line` and `column` of the text. Nothing in a text is ever evaluated.

```yaml
# Evening: slowly up, then waves until the battery is low.
when_running: ignore            # or restart
triggers:                       # any of them; none: by hand only
  - time: '21:30'
    days: [fri, sat]
  - attribute: box.battery      # or capability; is, above, below, or changes: true
    above: 90
  - device: box
    becomes: available          # or unavailable
  - automation: warm_up
    ends: completed             # or stopped, failed, any
  - button: Good evening        # or true; one at most. Fires nothing: the text of its Start button
conditions:                     # all of them, when a trigger fires; not for a start by hand
  - after: '20:00'
    before: '02:00'
  - not: { device: box, is: unavailable }
actions:
  - set: box.level
    to: { between: [10, 20] }
    over: 30s
    note: Warming up
  - wait: { between: [5s, 1m30s] }
  - repeat: forever             # or a number, or between
    until: { attribute: box.battery, below: 20 }
    actions:
      - play: box.level
        points:
          - { at: 0s, value: 5, with: { frequency: 50 } }
          - { at: 2s, value: 25, with: { frequency: 80 } }
        loop: true
        for: { between: [20s, 40s] }
      - pick:                   # one at random
          - weight: 3
            actions: [{ wait: 5s }]
          - actions: [{ act: box.beep, optional: true }]
      - choose:
          - if: { capability: box.light, is: true }
            actions: [{ set: box.light, to: false }]
        else: [{ set: box.light, to: true }]
  - together:                   # goes on once all have ended
      - actions: [{ set: box.level, to: 0, over: 10s }]
      - actions: [{ wait_until: { attribute: box.temperature, below: 30 }, at_most: 5m }]
  - finish: safe                # or as_is; also end_pattern, start_automation, stop_automation
```

- Durations are `1h30m`, `1.5s`, `500ms`; a wait is 100 ms at least. Times are those of the machine. A time that passes while the server is stopped is not caught up.
- `button` is the start by hand and nothing more: same route, same people, conditions left aside. `startLabel` gives its text, in the API and in the topic. An
  automation that has only this trigger does not start by itself, so nothing is asked of its critical controls.
- A trigger on a value fires when a known value that did not suit gives way to one that does. A device that comes back starts
  from what it has then, and one seen for the first time in the minute after the server started is no event.
- `over` is a pattern from the present value, so the device follows it as any other. A `play` with `loop` and no `for` goes
  on behind the actions that follow.
- `walk.ts` is one step ahead of the run: the step to come has its random values already, and they are those it will use. A step
  that follows a condition is not known until the condition is read: what is to come is then `decision`.

#### Blueprints

`packages/core/src/blueprints`. A blueprint is rules with holes, made to be shared: a whole automation (`kind: automation`), or actions to put among
those of any (`kind: actions`). Two examples for the `virtual` integration are in [blueprints/](blueprints).

```text
blueprint:
  name: Blinking light
  kind: actions
  description: Switches something on and off.      # optional, as author
  inputs:
    light: { name: Light, type: capability, kind: toggle }
    times: { name: How many times, type: number, min: 1, max: 100, step: 1, default: 3 }
actions:
  - repeat: !input times
    actions:
      - { set: !input light, to: true }
      - wait: 1s
```

| Type of input             | May also have                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| `device`                  | `integration`; `has`, a kind of capability                                               |
| `capability`, `attribute` | `kind`, one or a list; `unit`                                                            |
| `automation`              |                                                                                          |
| `number`                  | `min`, `max`, `step`, `unit`, `default`                                                  |
| `duration`                | `min`, `max`, `default`                                                                  |
| `time`, `boolean`         | `default`                                                                                |
| `text`                    | `max_length`, `default`                                                                  |
| `choice`                  | `options`, values or `{ value, label }`; `default`                                       |

`!input <key>` stands for a whole value, wherever a value of that type may be. It is checked as strictly as an automation, with the line of each problem. An unknown input, or one
used where its type does not fit, is an error; one that is not used, a warning. Refused as well: a script (`blueprint_script`), a blueprint in a blueprint
(`nested_blueprint`, so there is no cycle), the acceptance of critical controls (`blueprint_acknowledges`), and the id of a device or an automation written in the text
(`fixed_reference`), which would mean something else on another server. Limits: `BLUEPRINT_LIMITS`, 100 blueprints of 50 inputs, and 64 KB of text as for an automation.

An automation keeps the id of the blueprint and what was put in its inputs, never a copy:

```yaml
blueprint: evening_waves        # a whole automation
with: { channel: box.level, highest: 30 }
allow_critical_unattended: [box.lock]
```

```yaml
actions:                        # or among others
  - blueprint: blinking_light
    with: { light: box.light, times: 5 }
```

- **Expansion** (`expand.ts`). The inputs are put in their places, and what comes out is an ordinary content, which goes through the same checker and the same runner: rights
  of the owner at each command, ceilings, sensitivity, `isPersonOnly`, the general stop, sizes and counts. It is done again when the automation or its blueprint
  changes. A problem that comes from an input has the path of that input.
- **Critical controls.** Only whoever makes the automation accepts them, and by name: `true` is refused (`accept_by_name`). So a new version of the blueprint that moves
  another critical control is not accepted in advance: the automation no longer starts by itself until someone does.
- **Changing a blueprint** saves again every automation that uses it: the caller becomes the owner of each, and one that runs is stopped and returns to safety. One that is no
  longer right is kept, says what is wrong and does not start until it is corrected. `compare` tells all this before.
- **Detaching** writes the expanded content as the text of the automation. A blueprint that is used is not deleted (`blueprint_in_use`), unless `?automations=detach` detaches
  all of them first, or none if one cannot be.

| Route                          | Needs                |                                                                                              |
| ------------------------------ | -------------------- | -------------------------------------------------------------------------------------------- |
| `GET /blueprints`, `GET /blueprints/:id` | `automations.manage` | With the automations that use it. The second with `text` and `problems`            |
| `POST /blueprint-previews`     | `automations.manage` | `text` or `address`. What it is and what is wrong with it. Keeps nothing                     |
| `POST /blueprints`             | `automations.manage` | `text`                                                                                       |
| `POST /blueprint-imports`      | `automations.manage` | `address`, and the `hash` of what the preview showed: `content_changed` if it is another     |
| `POST /blueprints/:id/compare` | `automations.manage` | With `text`, or what is now at its address. Changes nothing                                  |
| `PUT /blueprints/:id`          | `automations.manage` | `revision`, and `text` (which cuts it from its address) or `hash`                            |
| `DELETE /blueprints/:id`       | `automations.manage` | `?automations=detach`                                                                        |

All but the plain deletion also need `devices.view`.

**From GitHub, and nowhere else** (`address.ts`, `store/github.ts`). A file of a repository, by its page (`https://github.com/<owner>/<name>/blob/<branch>/<path>`) or its
`raw.githubusercontent.com` address, or a gist (`https://gist.github.com/<user>/<id>`, with `#file-…` for one of its files). Anything else is refused before any request
(`address_not_github`, `invalid_address`): another host, a port, a query, credentials. No redirection is followed, 64 KB are read at most, and what is not text is refused. A request is
only made when a person or a token asks for it: nothing looks for new versions by itself.

#### Scripts

```yaml
uses:                           # all it may touch
  drives: [box.level]           # and read
  capabilities: [box.light]
  attributes: [box.battery]
script: |
  const target = random(10, 30, 5);
  announce('Slowly up');
  await wait(random('5s', '20s'), { note: 'Get ready' });
  const { applied } = await set('box.level', target, { over: '30s' });
  log(`got ${applied}`);
  while (await attribute('box.battery') > 20) {
    await play('box.level', { points: [{ at: '0s', value: 5 }, { at: '2s', value: applied }], loop: true }, { for: '20s' });
    const isDark = await waitUntil({ capability: 'box.light', is: false }, { atMost: '10s' });
    if (isDark) break;
  }
  finish('safe');
```

| Function                                              | Gives                                                                  |
| ----------------------------------------------------- | ---------------------------------------------------------------------- |
| `random(min, max, step = 1)`                          | A number at once; milliseconds from two durations. Shown as `drawn`. `Math.random` throws |
| `wait(duration, { note })`                            | A duration is a text, or milliseconds                                  |
| `waitUntil(condition, { atMost, note })`              | Whether it was met. The conditions of rules                            |
| `set(target, value, { over, note, optional })`        | `{ applied }`; null if it was taken                                    |
| `act(target, { for, note, optional })`, `play(target, pattern, { for, note, optional })`, `endPattern(target, { note, optional })` | As in rules |
| `capability(target)`, `attribute(target)`, `isAvailable(device)` | The present value, or null                                  |
| `announce(text)`                                      | Shows what comes next, which nobody else can know. Null clears it      |
| `log(text)`                                           | A line of the log                                                      |
| `finish('as_is' or 'safe')`                           | Ends the run                                                           |

All but `random` return a promise. Errors have a `code`: that of the API, `invalid_call`, or `not_declared` for what is not in `uses`; one that is not caught ends the run.

**Isolation** (`script-process.ts`, `script-child.ts`). A script runs in a process of its own, started with it and killed with it. None exists otherwise.

- The process has Node's permission model without any permission (no files, network, processes, workers or native code), an
  empty environment, no compilation of texts, no JIT, 32 MB of heap and a low priority. The code runs in a context of its own that holds the language and
  the functions above. It talks to the server in JSON lines, each checked as if it came from anyone: the server alone holds the rights, the devices and the timers.
- A script that does not answer for about 8 seconds loops without waiting, and fails (`script_unresponsive`). Killing one takes no
  cooperation from it. Too much memory only ends its own process (`script_out_of_memory`).
- One costs about 55 MB of resident memory, 24 of them its own, and a tenth of a second to start, measured on a PC: not yet on a Raspberry Pi.
- **What it does not protect against**: Node says that neither its permission model nor `node:vm` stops determined malicious code. A flaw in
  V8 or in Node would give the rights of the system user of the server, whom the process shares, and any capability the service passes on
  (`CAP_NET_RAW`). It may also use one core at low priority. Someone else's script deserves to be read first.
  If the server is killed outright, a script that waits ends by itself; one in an endless loop stays until the service manager ends it.

### Integrations

`integrations/<id>/manifest.json` is read at start: identity, SDK version, and matchers for discovery. The code
(`dist/index.js`, or `src/index.ts` when the core itself runs from source) is imported when the integration is
enabled and used. The SDK is frozen since its version 1.0.0, and only added to since; it is at 1.1.0, which is not the version of the server: `SDK_API_VERSION`, its first number, must
be equal on both sides. What may change, and how, is in [its README](../packages/sdk/README.md). `packages/sdk/surface.txt` holds everything it
exports, and a test fails when that changes without the version.
[`integrations/README.md`](../integrations/README.md) is the guide for writing one.

An integration exports `createFlow`, `parseEntry` and `setup`:

- A **flow** returns a form, an entry to create, or a reason to give up. The core checks values against the
  fields before the integration sees them. A flow lives in memory: 20 at most, 15 minutes without an answer, 60
  seconds per step.
- An **entry** is stored with data only the integration understands and checks (`parseEntry`). The API never
  returns it: it may hold secrets.
- `setup` declares devices with a driver (`send`, and optionally `stop` and `watch`) and says through the handle
  what becomes of them. It must return within 15 seconds: connecting happens in the background, for which
  `keepConnected` handles retries. The `signal` of the entry ends everything.

Disabling an integration hides its devices but keeps their ids, names and limits. Its code stays in memory until
the server restarts.

A community integration brings its own copy of the SDK. Its errors are recognised all the same: `instanceof
CommandRefusal` and `instanceof TransportError` go by the name of the error (`packages/sdk/src/errors.ts`).

Its texts are in English, in the API too. `translations/<language>.json` next to the manifest gives, for each English
text, how to say it. `GET /translations/:language` returns those of all integrations, read once per language and again
when the store changes one; the interface looks texts up there, so that changing the language asks for one small file and no reload.

### Store

`packages/core/src/store`. `Store` holds the rules; each other file does one thing and knows nothing of the rest.

| File                  | Role                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `github.ts`           | The only way out: which hosts, redirections, sizes, timeouts, rate limit                   |
| `listing.ts`, `index-file.ts` | The list of community integrations ([format](store-index.md)), kept for when there is no internet |
| `update-checks.ts`    | When to ask for later versions, and what was learnt                                        |
| `unpack.ts`           | A strict reader of `.tar.gz`                                                               |
| `versions-folder.ts`  | What is on disk, and what is read of a manifest                                            |

| Route                                       | Needs                  | Does                                                   |
| ------------------------------------------- | ---------------------- | ------------------------------------------------------ |
| `GET /store`                                | `integrations.manage`  | Every integration, the state of the index and of checks |
| `POST /store/previews`                      | `integrations.install` | Downloads and describes, without installing            |
| `POST /store/previews/:id/confirm`          | `integrations.install` | Installs what was shown, named by its SHA-256          |
| `DELETE /store/previews/:id`                | `integrations.install` | Forgets it                                             |
| `POST /store/integrations/:id/go-back`      | `integrations.install` | Returns to the version kept                            |
| `DELETE /store/integrations/:id`            | `integrations.install` | Removes the code; with `?entries=forget`, the devices too |
| `POST /store/check`, `PATCH /store/settings` | `integrations.install` | Asks now; turns the daily check on or off             |

`integrations.install` is one of the `SESSION_PERMISSIONS`: an access token gets `token_not_allowed` whatever its
owner holds. All need `integrations.manage` too, since they answer with integrations. Someone restricted to
certain devices cannot change an integration that has others (`device_not_allowed`).

**Two steps.** A preview takes the latest release, compares the SHA-256 of the archive with the one GitHub gives and
the one the index pins, unpacks it to a temporary folder and reads its manifest. Nothing of it is imported. It lasts 15
minutes and belongs to whoever asked. The confirmation must repeat the SHA-256; it installs the files already there,
so a release that changes meanwhile changes nothing.

**What the store guards.** The code of an integration runs with all the rights of the server: nothing here limits it
once enabled. What is guaranteed is that what was shown is what is installed, and that reading what others publish is
harmless by itself.

- Requests go over HTTPS to `api.github.com`, `raw.githubusercontent.com`, `github.com` and the two hosts it sends
  downloads to. Addresses are built from `owner/name`; only a download follows redirections, by hand, within
  these hosts. No cookie, no account, and `nexum-plus/<version>` as the only thing said.
- An archive holds plain files and folders under names that mean the same on every system. Links, devices, extended
  headers, `..`, two names that differ by case, compiled code and anything outside the convention are refused. Sizes are counted while it
  is read (`ARCHIVE_LIMITS`): 20 MiB compressed, 60 MiB unpacked, 20 MiB per file, 500 files.
- A manifest cannot make itself official, take the id of an official integration, nor that of one installed from
  another repository.

**On disk**: `<data>/integrations/<id>/<version>_<start of the SHA-256>/`, which never changes once there. Node keeps a
module for ever under its address, so other code must be in another folder, even under the same version number. One
previous version is kept. `.tmp` and unknown versions are deleted at start; a folder nobody installed is left
alone and not loaded. What fails the checks at start is reported (`broken`), not loaded, and can be installed again.

**Updating** one in use needs no restart (`IntegrationManager.replace`). The new code is imported and shown the stored
entries before anything stops. Then devices are made safe, entries torn down and set up again. If the new version refuses an
entry or fails to set it up, the present one comes back with the data it had, and the answer is `update_failed`. An
entry that only cannot reach its hardware is no failure. The code of the former version stays in memory until the
server restarts: an integration that leaves timers behind after its `signal` ends keeps them until then. The general stop is not touched.

Going back gives entries the data they had with that version when it cannot read the present one. Removing an integration keeps its
entries, dormant: installing it again, from anywhere, gives them to it, and the preview says when that is another repository.

**Checks** happen once a day while a community integration is installed, on demand, and when someone reads a list more
than an hour old. They use ETags, one request at a time, and stop as soon as GitHub asks to wait.

To try it without GitHub: [store-index.md](store-index.md#trying-the-store-without-github).

### Versions and updates

Three parts follow the same rules: the release (`scripts/release.mjs`), the installation (`packaging/`) and the server
(`packages/core/src/update`).

**A release** `vX.Y.Z` holds, for `<arch>` `arm64` and `x64`:

| File                                        | Content                                                                          |
| ------------------------------------------- | -------------------------------------------------------------------------------- |
| `nexum-plus-<version>-linux-<arch>.tar.gz`  | Node, the built server and interface, official integrations, libraries, licences |
| `nexum-plus-<version>.json`                 | What the archives are: versions that can go to it, data formats, sizes, SHA-256  |
| `nexumplus-sdk-<version>.tgz`               | The SDK, as `npm pack` makes it                                                  |
| `install.sh`, `SHA256SUMS`                  |                                                                                  |

Nothing is compiled: native libraries come with prebuilt files for every system, and an archive keeps those of its own. The same source gives the
same archive. Node is pinned with its SHA-256 in `packaging/release-inputs.json`, with `minimumVersion`, the oldest version that can be updated
directly. Raise it when a migration needs an intermediate version.

*Making a release*: set the version in `package.json`, `packages/core` and `packages/app` (and `npm install` for the lock file), write its
part of `CHANGELOG.md`, push, then push the tag. `.github/workflows/release.yml` checks, builds, starts each archive on Debian 12 on its own processor, and
publishes. A tag with a dash (`v1.2.0-beta.1`) is a trial, never offered by the server.

**On the machine:**

| Path                                      | Belongs to |                                                                 |
| ----------------------------------------- | ---------- | --------------------------------------------------------------- |
| `/opt/nexum-plus/run`                     | root       | The start script                                                |
| `/opt/nexum-plus/versions/<version>/`     | `nexum`    | The present version and the one before                          |
| `/opt/nexum-plus/versions/current`, `previous` | `nexum` | Small texts that name one                                       |
| `/var/lib/nexum-plus/`                    | `nexum`    | The data, and `updates/`: backups and the change under way      |
| `/etc/nexum-plus/nexum-plus.env`          | root       | Port, address, folder of the data                               |
| `/etc/systemd/system/nexum-plus.service`  | root       |                                                                 |

The service may write its own versions. Someone who took control of it could leave code there that comes back at each start, but never as root; they could
already, through a community integration. A helper with the rights of root would have prevented it, by giving root an archive to read that they chose.
So root never runs, nor writes by name, anything in what belongs to `nexum`: the installer does it as `nexum`.

**A change of version** is decided by one file, `updates/pending`. Before it exists nothing happened; after, the start script finishes or undoes.

1. The server downloads, checks (SHA-256 of `SHA256SUMS`, of the description and of GitHub), unpacks beside the versions, and runs `node --version`. This is the preview.
2. Confirmed, it puts the version in its place, refuses commands, makes devices safe and closes everything. Then it saves the database
   and links the community integrations in `updates/backups/<number>-<version>/`, writes `pending`, and ends.
3. The start script puts back the data of the former version if it is a return, names the new version `current`, counts the start and starts it.
4. The new version migrates the data. Five seconds after it listens, it writes `previous` and deletes `pending`. Until then it does not touch the
   history, which has no backup because of its size.
5. If it ends twice before that, or does not confirm within 90 seconds, the script puts the database and the version back, and leaves `updates/outcome` for the server to tell.

Every step can be done again after a power failure. No date decides anything. When the present version is damaged without a change under way, the one before is started; when
none can be, the script says so in the journal and waits 30 seconds before it ends. Three backups are kept, that of the previous version among them. A server refuses a
database of a later format.

**Being driven** (`driving.ts`). A change waits until no automation runs and no device plays a pattern, has a value on its way or rising, is known to be away from
a safe value, or got a command in the last 10 seconds. Something sensitive without a safe value counts as soon as it is not zero. A value nobody knows does not
count, nor does a device out of reach. The answer `device_in_use` lists them in `blockers`. Nothing forces it. After a general stop only a lock someone chose to keep closed is
left, because a server that ends opens it. The general stop stays through the change, also when it was pressed while the new version was still to be confirmed.

| Route                                      | Needs           |                                                                          |
| ------------------------------------------ | --------------- | ------------------------------------------------------------------------ |
| `GET /system/update`                       | `system.view`   | Present, available and previous version, step, outcome                   |
| `POST /system/update/check`, `PATCH /system/update/settings` | `system.update` | Asks now; turns the daily check on or off              |
| `POST /system/update/previews`             | `system.update` | Downloads and checks the latest version, or `version`                    |
| `POST /system/update/previews/:id/confirm` | `system.update` | Installs what was shown, named by its SHA-256, and restarts              |
| `DELETE /system/update/previews/:id`       | `system.update` | Forgets it                                                               |
| `GET`, `POST /system/update/return`        | `system.update` | What returning would lose; returns                                       |
| `POST /system/update/outcome/read`         | `system.update` | Someone read what became of the last change                              |

`system.update` is one of the `SESSION_PERMISSIONS`, and needs `system.view` too. The check asks for a public page and says `nexum-plus/<version>` as the store does,
nothing else.

**Returning** brings back the data as it was when the version was left: what was added since is gone, passwords and tokens of that time work again. Sessions ended since stay
ended; whoever signed in since signs in again. The history stays, unless the former version cannot read it. There is one step back.

*Trying it on any machine*, Windows with Git included: `npm run build`, then `node --conditions=development scripts/update-samples.mjs <folder>`, which says what to start.
`scripts/smoke.sh <archive>` starts an archive on the system it is for.

### Transports

An integration asks the core for a serial port or a Bluetooth device, through `serial` and `bluetooth` of its flow
or entry, and only if its manifest declares them. `transports/transport-hub.ts` gives each flow and entry its own
view: whatever it still holds is closed at its end, after the devices were made safe. The network needs nothing from
the core. Behind the hubs, `Hardware` is an interface that tests replace with the fakes of `@nexumplus/sdk/testing`.

- **Serial** (`serialport`): a port belongs to one flow or entry at a time, and the error names the holder. The core
  never writes to a port by itself.
- **Bluetooth** (`@stoprocent/noble`): one adapter, one scan shared by whoever looks, one connection being
  established at a time, during which the scan pauses. A device is connected to only once seen. The adapter is let
  go 5 seconds after the last use. Without an adapter or the right to use it, those who asked get
  `adapter_unavailable` and the next use tries again. The thread that reads its socket never ends, so the server
  ends itself once everything is closed and saved, rather than wait to be ended.
- Libraries are imported on first use, and none is needed by the server itself. Both native ones come with prebuilt
  binaries for 64-bit ARM and x64.
- On Linux, serial ports need the group `dialout`. Bluetooth is driven without BlueZ and needs `CAP_NET_RAW` and
  `CAP_NET_ADMIN`: the installer grants both to the service.

### Discovery

A scanner (`discovery/scanner.ts`) announces items: a source, a key, a name, properties. Matchers of every
manifest are tried, enabled or not, which is how an integration can be recommended. What none claims is left out, of the
API too, even if it was ignored before. Items stay known after the
scan, so that a flow can start from one, and are forgotten when the next scan starts. `NEXUM_DEMO=1` adds a scanner
that finds a virtual device.

| Source      | Finds                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| `serial`    | Serial ports on USB, listed every 3 seconds. Flows offer every port, recognised or not               |
| `bluetooth` | Devices in range                                                                                     |
| `mdns`      | Services of the types manifests ask for, on every network of the machine; opens nothing without any  |

A flow that looks around only starts the scanners its manifest has matchers for. A matcher that could never match (an
unknown property, a transport not declared) makes the manifest refused.

### Settings and guided setup

`GET /onboarding` (public) tells whether the administrator must be created. The steps that follow are
in `/setup` (`system.manage`): `sound`, `settings` and `integrations`, each `pending`, `done` or `skipped`, for the
installation as a whole. The setup is finished when none is pending. `sound` counts as skipped where the setup
had started before this step existed.

### Name on the network

The server answers by itself for `nexum.local` over mDNS (`system/network-name.ts`, with `multicast-dns`), without
needing `avahi-daemon` and next to it when it runs: both share UDP port 5353. The setting is `/settings/network-name`
(`system.manage`): on or off, and the name wanted. `state` is `held`, `probing`, `taken`, `off`, `no_network` or
`local_only`; `host` is the name held and `url` the address of the interface. `GET /onboarding`, public, gives `state`
and `host` too: the installer shows them, and the network hears them anyway.

- **Only when the network can reach the server.** It starts once the server listens, and nothing is opened when that is on
  a loopback address, as while developing and in tests (which only use fake sockets).
- One socket per interface, which gives the IPv4 address of that interface. The server listens on IPv4 only: every answer
  holds that address and an NSEC record saying there is only `A`, whichever of the two was asked for. Windows asks for the
  IPv6 address alone and gives the name up when the other one is not among the answers. Plain DNS clients such as `dig` are
  answered directly, when they are on the same network.
- **A name is asked for before it is taken**, three times 250 ms apart. When another machine answers, `nexum-2` is tried,
  then up to `nexum-9`. An answer with an address of this machine is not a conflict: it is avahi, when the machine is
  called `nexum`. Its name is then shared: no NSEC and no goodbye, which would undo what avahi says.
- The name held is stored, and tried first at the next start: two servers do not swap names.
- Interfaces are listed every 10 seconds. A new address, or a socket that failed and opens again, leads to asking and
  announcing again. Without network, it waits.
- Another machine that answers later for the same name leads to one warning and to asking again, after a random delay
  of up to 2 seconds: of two servers that find each other, the first to ask gives way.
- A change of name and the end of the server say goodbye (TTL 0), for at most half a second when stopping.
- A change is answered once its outcome is known: a page opened with the former name is refused from then on, and
  could not ask for the new one.

### Storage

SQLite through `node:sqlite` (no native add-on), in `nexum.db`, behind the `Storage` interface. WAL mode with
`synchronous=NORMAL`: few flushes, and a power cut may lose the last writes but does not corrupt the file.
Migrations are numbered, each in a transaction; a released one is never edited. "Last used" times are written at
most every 5 minutes (tokens) or hour (sessions). Live values are never stored, limits and the general stop are.
A layout is one JSON value, without `missing`; the devices it names are not foreign keys. An automation is its text, its owner and who may start it: timelines are never stored, and what is kept of runs is in the log.
`community_integrations` says which versions of the store are installed: the folders alone count for nothing. The index as last read and what is known of
releases are among the settings. `audio_clients` holds the browsers and apps sound was turned on in, `device_audio` where a device is heard when that was chosen; the default is a setting. The log and the history have a file of their own, `history.db`.

### Audio

`audio/` owns the outputs and what plays on them. A source says what to play and for which device, never where: people choose that.

- **Outputs** have a stable id, a name, a kind and a state:

| Kind          | Id                          | What it is                                                                                     |
| ------------- | --------------------------- | ---------------------------------------------------------------------------------------------- |
| `server`      | `server:<ALSA name>`        | Of `aplay -L`: `default`, then the `plughw` ones, which convert any sound. None without `aplay`, looked for in `/usr/bin` and `/usr/local/bin`, never through `PATH`. Looked at again at each `GET /audio` |
| `client`      | `client:<id>`               | A browser or an app. Available while it is connected with sound on                              |
| `integration` | `integration:<entry>:<key>` | Registered with the SDK. It goes away with its entry                                            |

- **Targets** are a list of output ids. `clients` stands for every client connected with sound on when the sound starts. The default is
  `PUT /audio/default` (`system.manage`); until someone chooses it, `server:default` when the machine has one, otherwise `clients`. A device that makes
  sound (`playsAudio`) may have its own: `PUT /devices/:id/audio` (`devices.configure`, with the rules of that device). Null goes back to the default.
  An output that is chosen stays in the list, unavailable, while it is away. A client that is forgotten or an entry that is removed leaves every
  choice, and a choice left empty gives way to the default.
- **One output, one sound.** Several sounds play at the same time on different outputs, never two on one: a new sound takes the place of what each of its
  outputs plays, whichever device or integration that comes from. The former is stopped there, and the new one starts once it is silent, or after a second
  for an output of an integration that does not stop. Elsewhere the former goes on. Being replaced counts as being stopped, not as a failure: nothing in the log of the server nor in
  `sound.<output>`, and once it has ended or been replaced everywhere its source sees it end without an error. Of several sounds asked for at once, the
  latest stays. Two ids are two outputs, even when `server:default` leads to the same card as a `plughw` one.
- `POST /audio/test` (`system.manage`) plays a tone of 0.6 s on the targets given, or on the default with null. It is a sound like any other. It answers
  once it was heard, 10 s at most, with the outputs that failed.
- **One sound, several outputs**: each reads the same samples from the beginning (`shared-samples.ts`), and the source is read no more than 256 KB ahead of
  the fastest. An output more than 32 MB behind is given up. They are **not synchronised**: each starts when it can, and two of them in one room are heard apart.
- An output that fails does not stop the others, and `sound.<output>` of the device says which. The source is only told when all of them failed: `no_output`
  when none was there, `failed` otherwise. `clients` with nobody connected counts as a failure only when it is the only target.
- A sound has no limit of duration: that is for its source. The general stop ends it everywhere, as do the end of its entry and of the server.

**Clients.** An id is made at random by the browser and kept there, for each account that signs in; it belongs to that account, and another one gets
`audio_client_taken`. The server remembers 50 per account: beyond, the one away for longest that nobody chose makes room. Several tabs are one client, one of which plays: the
latest whose browser lets it, otherwise the latest. Whoever has the account may rename it, as may `system.manage`, which also lists them with their account and
forgets them. An app does this:

1. `audio_on`, with `client` (16 to 64 letters, digits, `-` or `_`, at random), `name`, only used the first time, and `ready`, whether it can play without another gesture. The
   result carries `audio: { client, name }`. Send it again after each connection, and when `ready` changes.
2. At `audio_play`, read `url` with the same session or access token as the connection, and play while it arrives: WAV, PCM of 16 bits, whose header announces the largest length
   when the sound is still being made. Send `audio_report` with `started`, then `ended` once it was heard, or `failed`, with the reason `blocked` when the system
   refused to play.
3. At `audio_stop`, be silent at once; nothing is reported. It always comes before the `audio_play` of a sound that takes the place of this one: there is one at a time. `audio_client` gives a new name. `audio_off` says that the client was forgotten: forget the id, and turn sound off.

A tab that goes away while it plays has failed. `GET /audio/streams/:id` answers only the credential of the connection the sound was sent to, and
`unknown_stream` (404) to anyone else and once the sound is over.

**Speakers.** An output of an integration receives the format, the samples, and an address that a device of the network reads by itself:
`/audio/shared/<key>.wav`. It is public because a speaker signs in nowhere. The key is 256 random bits, made for one sound on one output, stored nowhere but in memory, by its
hash, and it ends with that sound. It is not an access token: it opens that sound, and nothing else. The address is on the network of the speaker when the
integration says where that one is.

**Sources.** Voices runs Piper or eSpeak NG, and hands over what it writes. It keeps its own limit on how long a text may take. An entry from before that named an output has it as the choice
of its device. The virtual box beeps, and the virtual speaker makes no sound: its simulator tells how many it heard and how long the last one was.

### Log and history

`history/` records two things, from the installation on, for 30 days unless changed:

- **The log**: commands sent to devices, those that were refused, and the life of automations. Nothing else: no connection, no change to
  accounts, and no line for a general stop, which shows through what it ended and refused.
- **The curves**: numeric attributes of devices, and capabilities with a level, a position, a number or a switch (0 or 1), as they were
  applied after limits.

| Route                    | Needs            |                                                                                          |
| ------------------------ | ---------------- | ---------------------------------------------------------------------------------------- |
| `GET /log`               | `history.view`   | From the latest line. `limit` (200 at most), `before`, and filters that add up: `device`, `capability`, `account`, `token`, `automation`, `run`, `kind`, `outcome`, `from`, `to` |
| `GET /history/series`    | `history.view`   | The curves of a `device`                                                                 |
| `GET /history/points`    | `history.view`   | One of them, between `from` and `to`, in at most `points` points                         |
| `GET /history/settings`  | `history.view`   | What is recorded, for how long, the size of the file, and what is wrong with it          |
| `PATCH /history/settings` | `history.manage` | `recording`, `days`: 1, 7, 14, 30, 90, 180 or 365                                       |
| `POST /history/erase`    | `history.manage` | `{ "everything": true }`, `{ "before": time }` or `{ "device": id }`; tells how much was removed |

Whoever may read reads everything, whatever devices they are restricted to. `history.manage` is one of the `SESSION_PERMISSIONS`, and
needs `history.view` too.

**Lines.** Commands less than 5 seconds apart, from one author on one capability, are one line for a minute at most, with the first, last,
lowest and highest value and how many they were. Refused ones too, by error code; those that name a device or a capability that does not
exist are one line for all. A line with `growing` may still change. `failed` is for what was accepted and did not reach the device.
Names are as they were. An author gets 600 lines at once, then one a second: beyond that, `not_kept` says how many things were left out.

**The topic `log`** changes a growing line in place. A client subscribes, then reads a page of `GET /log`, and puts both together by
`id`; ids grow in the order things began, whatever the clock said. When `revision` changes, something was erased: read again.

**Attributes** are recorded from what is read anyway. An attribute the device must be asked for has a curve while someone looks at the device
or an automation needs it, and a gap otherwise; one the device sends by itself always has one. Recording never subscribes to a
device, so it costs no radio, no battery and no polling.

**Points** are buckets of 10 seconds (lowest, highest, mean weighted by time, last), written only when the value changed in them. After two
days they become buckets of 5 minutes. `last` is null when nobody knew the value any more, which is a gap in the curve. Reading fills what is
flat, and gathers buckets to stay within the number asked for.

**The file** belongs to a thread (`history-worker.ts`): an SD card that takes a second to answer delays neither a command nor a stop.
Lines are written every 10 seconds, curves every 5 minutes, since each touches its own page of the file; both when the server stops. A power cut
loses that much. Nothing is written while nothing changes. What is not written yet is found by reads all the same.

- Each hour removes what is too old, a day at most at a time, and the oldest beyond 200 MiB. A value that has not changed for that long stays.
- A clock that is set ends curves at the former time and starts them again at the new one. When the server starts at a time already past in the
  file, or before 2026, nothing is written nor removed until the clock is set, for ten minutes at most; what was recorded meanwhile is then
  dated again. A clock a year ahead costs a day of data an hour, not everything.
- A file that is `damaged` or of a `newer_version` stops the recording; erasing everything makes a new one. With `disk_full`,
  `not_writable` or `unavailable` the server tries again each minute, and keeps a bounded number of lines and points until then.
- What is erased on request is overwritten in the file. A device that is removed takes its curves with it; its lines stay until they are too old.

**Trying it with a lot of data**: with the server stopped, `node scripts/history-samples.mjs <data folder> [days] [hours a day]` fills the file for the
devices it knows. `node --expose-gc scripts/history-measures.mjs <folder>` measures what recording costs on a machine.

### MCP

`POST /api/v1/mcp` lets an AI assistant see and drive devices with an MCP token, through the Model Context Protocol. It is off until
whoever holds `system.manage` turns it on (`GET` and `PATCH /mcp/settings`, a card of the system page); until then it answers `mcp_disabled` (403).

- **Transport** (`mcp/protocol.ts`, no dependency): Streamable HTTP, one JSON-RPC message in, one JSON answer out. No session and no
  stream, so `GET` and `DELETE` answer 405. Revision `2026-07-28`, where each request says its revision and there is no handshake
  (`server/discover`), and the three before with `initialize`: `2025-11-25`, `2025-06-18`, `2025-03-26`, the last one with its batches (50 messages
  at most). The official client is a development dependency: the tests connect it to a server, in both ways.
- **Access**: `Authorization: Bearer` with an MCP token only, on a route with `config.token: 'mcp'`. An API token is refused (`api_token_not_for_mcp`), a cookie is not looked at (401 with `WWW-Authenticate: Bearer`), and
  a foreign `Origin` is refused even with a token. Rights are those of the token at each request: one revoked, expired or narrowed is so at once.
- **Tools** (`mcp/tools.ts`) call what the routes call, with the token as author: rights, ceilings, the general stop, pacing and the log are the same, and nothing
  about them is decided here. One whose permission is missing is not listed, and is refused when called anyway. A refusal is a result with `isError`
  that holds the error of the API; only a mistake in the protocol, or a tool that does not exist, is a JSON-RPC error.

| Tool                                      | Needs                                                      |
| ----------------------------------------- | ---------------------------------------------------------- |
| `list_devices`, `get_device`              | `devices.view`                                             |
| `set_capability`, `start_pattern`, `end_pattern` | `devices.control`                                   |
| `stop_everything`, `get_stop_state`       | `safety.stop`                                              |
| `list_automations`, `get_automation`      | `devices.view`                                             |
| `start_automation`                        | `automations.start`                                        |
| `stop_automation`                         | `automations.start` or `safety.stop`                       |
| `read_log`                                | `history.view`                                             |

- No tool releases the general stop, writes an automation, configures a device or touches accounts, integrations, dashboards or settings, whatever the token
  holds. Nor does the token do it elsewhere: it holds only what these tools ask for (`MCP_PERMISSIONS`), and no other route accepts it.
- `mcp/views.ts` gives a model the description, the present values and the rights together: for each capability, whether this token may drive it, why not, and
  the ceiling with its source. One marked `isPersonOnly` is shown with it, never `drivable`, and refused as `person_only` whatever the token holds. The run of an automation comes from its live topic, one branch after the other.
- `start_automation` requires the `revision` that was read, where the API leaves it optional. Asking the person before a critical capability
  leaves its safe value, or before an automation whose `confirm` is not empty, is an instruction to the model: as over HTTP, the
  server does not require it. A token whose `maxSensitivity` is below `critical` is what prevents the former; an automation has the rights of whoever wrote it.
- Commands are in the log under the name of the token. A line does not say its kind: a token of its own for each assistant tells them apart.
- There is no limit on the number of calls: a stop or a lower value must never wait, and commands are already paced for each capability.

### Interface

- The visual identity is `packages/app/src/brand` only: colours, `theme.css` (fonts and component rules), icons,
  wordmark. The dark theme is the designed one; the light theme only follows it.
- Red is reserved for the general stop and destructive actions. Form errors are amber.
- Fonts are bundled, nothing is fetched from another origin. Bowlby One is for the wordmark only.
- Icons are Font Awesome Free, registered one by one in `brand/icons.ts`. A Vuetify component that needs another
  built-in icon needs its alias there, otherwise the icon is empty.
- The shell owns the page title, the navigation and the general stop, which stays in view on every page. A phone
  has at most four entries at the bottom, the last one being "More".
- The navigation holds what is used every day. Integrations, audio, users and system are under "Settings" (`/settings`), the last entry of the
  sidebar, above the account, and under "More" on a phone. The page lists those the account may open (`router/settings-pages.ts`), and the entry is
  there only if there is one. It carries the sum of their counts.
- Text states a state or names an action. It does not explain.
- Pages are loaded on demand. The build writes `.br` and `.gz` files; the core never compresses. Hashed files are
  cached for good, `index.html` never. The core lists the files once, at start. A hashed file that is not there answers 404 with
  `page_file_gone`: the page was loaded before an update.
- Pages declare who they are for (`meta.access`), which hides them; the server decides. `meta.section` keeps
  the navigation entry lit on the pages below it. A list of permissions in `meta.access` asks for any of them. What an account may not do is hidden, not greyed out,
  except on a device: its controls stay, disabled, with the reason, since their state is still worth seeing.
- Rights are followed live. The `identity` message replaces the permissions of the session, and a page that may no
  longer be seen gives way to Home. What can be driven, how far and whose limit it is come from the topic `access`
  only (`devices/access.ts`): the interface never works a right out. A session that ends (`4401`) leads to the
  sign-in page, which says when the account expired; the browser deduces it from the expiry it was told, because
  the server has already deleted the session.
- Restrictions and expiry are one form for accounts and tokens (`access/grant.ts`, `AccessFields.vue`). Only what
  changed is sent, and ceilings go as a whole, dormant ones as they came. A token is edited from what it gives now
  (`effective`), as anything beyond what its owner holds would be refused.
- A device is drawn from its description alone (`components/device`). The stores translate what integrations say
  (`integrations/translate.ts`), so that components only see the chosen language; names given by users are left alone.
  What can happen to any link (`linkErrors`) has its words in the interface. `stores/devices.ts` keeps the descriptions and reads one again when its `revision` changes, all of
  them after a reconnection, since revisions start over with the server.
- **Dashboards**: Home shows the one the account opens on, and each has an address (`/dashboards/:id`). With several, a
  row of tabs appears under the title. What can be done with one is in the menu beside the title, which is not there when
  there is nothing to offer. `stores/dashboards.ts` follows the topic `dashboards`, chooses the one on screen, and
  reads a layout again when its revision changes. On Home, a new choice of opening dashboard or another order does not
  replace the one on screen; one that is hidden or deleted gives way to the one the account opens on.
- `composables/device-panel.ts` holds what every card needs to drive a device: why it cannot be driven, sending, the last
  refusal, patterns. All cards are built on it, and on the same controls, so that none has rules of its own.
  `HomeView` follows the live values of every device of the layout, so that a card made again elsewhere on the page has them at once.
- **Custom cards** (`cards/`): `modules.ts` registers a class once per address, `host.ts` places the element and gives it its
  contexts, `context.ts` makes them, a part that did not change being the same object, and `commands.ts` turns `send`
  into the way of any control. When the module, the constructor or the setter fails, the plain card of the device
  takes its place. The element is `inert` whenever the device cannot be driven.
- **Editing** works on a copy (`dashboards/layout.ts`, `dashboards/editor.ts`), sent whole by "Save"; without a change nothing is sent, so
  an automatic dashboard stays so. The cards are cut short and inert, and send nothing (`FROZEN`). Everything moves with buttons, which
  serve touch and keyboard alike. An automatic layout beyond the limits of a section is cut into several.
- A layout that changed elsewhere never replaces work under way: if only what is missing differs, the editing goes on
  from the new revision; otherwise the user keeps one of the two versions. An error of the server is shown on the
  card or the section that its `path` names. What is `missing` is hidden when looking, and named, with a way to remove it, when editing.
- **Automations** are the third entry of the navigation, on a phone too: they are used every day,
  by people who set nothing up. `stores/automations.ts` follows the topic `automations` while a page needs it and reads the list again when a
  revision or a refusal changes. `composables/automation-run.ts` starts and stops one the same way everywhere: it reads the automation at that moment, asks once if
  `confirm` names something, and sends the `revision` it asked about.
- What a run does comes from its topic only (`automations/timeline.ts`). Elapsed and remaining times are counted in the browser from
  `startedAt` and `durationMs`, against the clock of the server (`api/server-clock.ts`), which may be far from the one of the browser. Lanes may have any numbers.
- **Writing an automation** (`automations/editor.ts`): one automation, as a text and as data, of which one may be ahead of the other. `POST /automation-check`, called
  when whoever writes pauses, turns the one that is ahead into the other and says what is wrong. The text is what is saved: with `base`, it has kept the comments, even those
  not saved yet. While what is drawn cannot be written, such as an action without a device, the text view is not available; while the text
  cannot be read, the visual one is not.
- The visual editor (`components/automation/rules`) edits places, which are the JSON pointers of the server (`automations/content.ts`). It replaces only what is at the
  place, so a key it does not know stays. One item is open at a time, and what it contains is always there. A problem is said at the closest place on screen
  (`automations/problems.ts`), up to the whole: none is lost. A device is never chosen for someone.
- **Blueprints** (`views/Blueprint*.vue`) are reached from the list of automations. An automation made from one shows what it asks for (`rules/LinkedBody.vue`), each type with
  its own field, and never the rules. Critical controls are accepted one by one, by name (`rules/AcceptedControls.vue`). What a blueprint says of itself is shown as text only. Before an
  import, its whole text is shown; before a change, the lines that differ and what happens to each automation.
- An automation says whose rights it has, and next to "Save", whose it will have. A save from elsewhere never replaces work under way: the user keeps one of
  the two versions. One deleted meanwhile is made again by "Save".
- A pattern being played is a line at the bottom of the card, with a button to end it.
- Commands, the stop and its release are WebSocket requests, matched to their answer by id. A control
  (`devices/drive.ts`) shows what was asked until the device reports it, sends its first value at once, then at most
  one every 100 ms, the latest winning. A level shows its actual value; what it is heading for is a line.
- Levels are dragged relatively, so that a touch alone never changes an intensity. A critical capability asks for
  confirmation when it leaves its safe value, never on the way back.
- The general stop goes over the WebSocket, then over HTTP if that fails or shows no sign of life within a second.
  Its button stays usable while everything is stopped, and shows it: colours reversed, and the state as its text, with a warning when a device did not confirm its stop or did not get it. The notice also opens a lock left closed.
  While a dialog is open, `PageStop.vue` draws the button of the page in the layer of that dialog, at the place measured on the page: it does not move,
  is not dimmed, and does not close the dialog. Tab goes from the last control of the dialog to it, then to the first. So every dialog is an `AppDialog`,
  which starts lower when it would reach under the button, and says to screen readers whether everything is stopped, the notice being behind it.
  The page keeps its place while its scrolling is blocked (`theme.css`), so that the header and the notice stay in view.
- Nothing may appear above a control while it is in use: a refused command is shown at the bottom of the card.
- **The store** is the page of integrations: those that are here, then those that can be installed. `stores/catalog.ts` follows the topic `store` for
  whoever holds `integrations.manage`, which gives the count next to its name in the settings. `GET /store` is read only while the
  page is open, because reading it makes the server ask GitHub, and again when `revision` changes. A version that changes, or a repair, reads the
  translations again. What each integration offers is worked out in one place (`offersOf` in `integrations/catalog.ts`): nothing of the store to
  who may not install, nor on an official one. Every card leads to the issues of its repository, that of Nexum+ for an official one. The
  server makes this address (`issuesUrl`) from a checked `owner/name`, never from an address someone else wrote; without a repository there is no link.
- Installing, updating and repairing are one dialog (`InstallDialog.vue`) over `integrations/preview-flow.ts`. A download cannot be stopped: left
  midway, its preview is thrown away when it arrives. After a refusal the preview starts again, unless the server still has it. Names, descriptions, notes
  and error messages of an author are text, wrapped and cut, never HTML or Markdown.
- An entry whose integration was removed stays among the configured ones, as not installed, and can be removed there for good.
- Integration forms are generic (`FlowDialog.vue`): fields, errors and steps all come from the server.
- The guided setup is `OnboardingView` (language, administrator) then `SetupView` (sound, name, recommended integrations). A page
  that is loaded again goes on at the first step left pending. Left halfway, it is offered again on Home, to the oldest account only.
- **Sound** (`stores/sound.ts`, `audio/player.ts`): a switch in the account menu, the click being the gesture browsers require. It is kept in the browser, as is its name. A page
  that was loaded again has no gesture yet: any click gives it one, and until then a notice says that the browser blocks the sound, with a button. Streams
  are read with `fetch` and scheduled part by part with Web Audio, so that they start before they are complete; this works without HTTPS too.
- `stores/audio.ts` follows the topic `audio`. `TargetChoice.vue` is how targets are chosen: by default (`DefaultOutputs.vue`, with the test sound) in the
  guided setup and on the audio page of the settings, for each device (`DeviceOutputs.vue`) on that page and in its own settings. In the guided setup this browser
  can be ticked before its sound is on: that turns it on, and it is chosen once the server knows it. The audio page is for whoever holds `system.manage` or
  `devices.configure`: the default, the test and the browsers to rename or forget only show with the first, and a device can only be changed by whoever configures it. The last output ticked cannot be removed. Where the last sound of a device was not heard is said at the bottom of its card.
- **The log** (`/log`) is hidden, with its requests, from whoever does not hold `history.view`; so are the curves of a device,
  the runs of an automation and the settings of the recording. `composables/log-feed.ts` puts the pages of `GET /log`
  and the topic `log` together by id. A line that did not change stays the same object (`history/lines.ts`), so that only
  the row of one that grows is drawn again. New lines wait while someone reads further down. Everything is read again when
  `revision` changes; a line that left the topic while it grew is read once more a minute later.
- The filters are in the address (`history/filters.ts`) and hold for live lines as for the server. `composables/line-text.ts`
  says a line in the chosen language. A `code` finds its words in `automations.failures`, `log.codes`, then `errors`; one that
  none of them knows is shown as it is. A capability is named by its device as it is now, or as it was recorded when it is gone.
- **Curves** (`history/curve.ts`, `CurveChart.vue`) are drawn as SVG without a library: the mean as a line, from the lowest to the
  highest as a band, nothing where nobody knew the value. A curve asks for about one point every two pixels, only once it is on
  screen, and goes on only while it is and the page is in front. The arrow keys move the reading as the pointer does.
- **The update of the server** is a card of the system page (`components/system/UpdateCard.vue`). `stores/update.ts` follows the topic `system/update` for whoever holds
  `system.update`, which gives the count next to "System" in the settings, and for the others while the page shows it. `GET /system/update` is read for what the topic only names
  (`answerMark` in `update/status.ts`): when the page is open, or when an outcome is still to be read. The outcome shows on every page until someone who may update closes it.
- Installing works as in the store: both are `composables/two-steps.ts`. What is in use comes from the preview, or from the refusal of the confirmation. `composables/live-blockers.ts`
  takes out what is known to have ended (an automation, everything after a general stop, a last command 10 seconds later); for the rest the user asks again, which installs when
  nothing is left. The return asks by itself every 3 seconds, since its description costs no download.
- After a confirmation, `stores/restart.ts` puts `RestartScreen` in the place of the page, whatever becomes of the connection or the session. It tries the connection every
  2 seconds and reads the version: another one, or a session that is over, loads the page again; the same one gives the page back, where the outcome says why. After 3 minutes
  it says that the server does not answer, and goes on.
- **A page of another version** (`stores/page.ts`) is noticed in two ways: the `server` message names another version than the first one heard, or a file loaded on demand is
  missing. Browsers do not tell a missing file from a server that is away, so the entry script of `/` is compared with the one in use (`update/page.ts`), which also makes a loop
  of reloads impossible. The page is loaded again at once unless `isEditing` finds something to lose: work not saved (`useUnloadWarning`), an open dialog, or a field that no
  longer holds what it held when it was entered. A notice then stays until the user reloads or goes to another page, which goes through the server.

## Build order

Lots 1 to 12 are built. Of the integrations of lot 3, the 2B and the Coyote 3.0 were tried by their owner on
a Raspberry Pi 4, and Voices was played there with eSpeak NG on the outputs of the server; the others have not
driven real hardware yet. The MCP server of lot 10 was tried with the official client library and by hand, not
with an assistant. The sound of lot 11 was played to its end by `aplay` on the Pi and by one browser on a PC,
and cut by the general stop in both, but nobody listened: no speaker was plugged in and the page was muted. It
was not tried on a phone nor in two browsers at once, and no real speaker has fetched a sound.

Of lot 12, the two kinds of token, the controls kept for a person, the stop button and the guided setup with
its sound step were tried in a browser on a PC. One sound per output was seen on the Pi with `aplay`: a test
sound took the place of a beep on one output, and both played on two. The stop of the 2B by its own command
was confirmed by the box on the Pi, in low power only, with its levels at zero. The Airbox integration 0.2,
with its re-arming, was only tried against a pretend Airbox. Blueprints and the button trigger were tried in a
browser with a virtual device and a stand-in for GitHub, not against GitHub itself. The name on the network
was tried on the Pi, next to avahi, from a PC under Windows 11: `nexum.local` opened, another machine that
asked for the name was refused it, a server started while the name was taken became `nexum-2.local` and kept
it after a restart. The other machine was played by `avahi-publish`: two real servers, a phone, a Mac, Wi-Fi
and the installer's own line were not tried.

The installer, the service, the update from the interface, its two ways back, the
return to the previous version and the removal of lot 9 were tried on a Raspberry Pi 4 under Debian 13 (arm64),
against a stand-in for GitHub: the repository is not public, no release was made by the workflows, and nothing
was tried on x64 or on Debian 12. The sizes and speeds measured for the
log and the history of lot 8 come from a PC, not from an SD card. The store of lot 7 was only tried against a
stand-in for GitHub on the same machine: the list repository does not exist yet and no community integration
is published.

1. Foundations
2. Device registry, config entries, capabilities with their limits, safety, discovery engine, guided setup of
   the first visit (language, administrator, basic settings, recommended integrations)
3. SDK and official integrations, in this order:
   1. What integrations need from the core: serial (`serialport`), Bluetooth (`@stoprocent/noble`) and network
      (WebSocket, mDNS) transports with their scanners, each loaded only when an enabled integration asks for
      it; translated texts for integrations; patterns streamed to a device (Coyote waveforms, funscripts);
      the lock setting of decision 7.
      Both native libraries ship prebuilt binaries for the Pi, so nothing is compiled there. No USB library:
      listing serial ports already gives the USB identifiers.
   2. Integrations that can be tried on real hardware, trials still to do: 2B (serial), Buttplug (through
      Intiface, network), DG-LAB Coyote 2 and 3 (Bluetooth, streamed waveforms).
   3. Integrations without hardware at hand, delivered as not verified on a device: ZC95, ET-312, SlvCtrl+
      components. Voices (speech), tried on the Pi with eSpeak NG, not with Piper.
   Airbox is a community integration: it waits for the store.
4. Accounts and rights refined (decision 16): custom roles, restrictions per account (devices, highest
   sensitivity, own ceilings, expiry), access tokens with their own narrower rights and restrictions, a
   separate right to release the general stop
5. Dashboards (several, with a selector only when there is more than one) and cards
6. Automations, with their live timeline (action in progress, action to come, durations as drawn)
7. Store
8. History and log, naming the account or token behind each command
9. Release: installer, self-update (check, notice, install from the interface, return to the previous version;
   an open tab reloads when its page files are gone after an update),
   a page for those who come from SlvCtrl+ (nothing is imported), documentation, SDK freeze
10. MCP server, on the rights, limits and log of lots 2, 4 and 8
11. Audio outputs (decision 22): the server's own, browsers and apps, speakers brought by integrations; SDK 1.1
12. Before the first release: tokens of two kinds with explicit permissions (decision 16); capabilities kept for
    a person, in the SDK 1.1 (decision 23); one sound per output, the test sound and the sound step of the
    guided setup; the states of the stop button; a link to report a bug on each integration; the 2B stopped by
    its own command; the button trigger and blueprints (decision 24); the name on the network, `nexum.local`
    (decision 25)
