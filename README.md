<div align="center">

<h1><img src="docs/readme/banner.png" alt="Nexum+: finds, drives and automates your devices, from your own Raspberry Pi" width="900"></h1>

[![Licence LGPL-3.0](https://img.shields.io/badge/licence-LGPL--3.0-00bd7e)](COPYING.LESSER)
[![Raspberry Pi and Debian, 64-bit](https://img.shields.io/badge/runs%20on-Raspberry%20Pi%20%C2%B7%20Debian%2064--bit-c51a4a?logo=raspberrypi&logoColor=white)](https://rubtatex.github.io/nexum-plus-docs/guide/what-it-is.html#what-it-runs-on)
[![Node.js 26](https://img.shields.io/badge/Node.js-26-5fa04e?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Vue 3](https://img.shields.io/badge/Vue-3-42b883?logo=vuedotjs&logoColor=white)](https://vuejs.org)
[![Status: in development](https://img.shields.io/badge/status-in%20development-e0a100)](#status)

[What it does](#what-it-does) · [Install](#install) · [Devices](#devices) · [Safety](#safety) · [Write an integration](#write-an-integration) · [API](#api) · [Development](#development) · **[Documentation](https://rubtatex.github.io/nexum-plus-docs/)**

</div>

<p align="center">
  <img src="docs/readme/dashboard.png" alt="The home dashboard on a computer: a simulated four-channel box with its limits, and the red Stop everything button" width="75%">
  <img src="docs/readme/phone.png" alt="The same dashboard on a phone" width="21.6%">
</p>

<p align="center"><sub>The home dashboard with a simulated device, on a computer and on a phone.</sub></p>

## What it does

Nexum+ is a server with a web interface for connected adult hardware: toys and e-stim boxes. It runs on a
Raspberry Pi or a Debian machine at home, and you use it from the browser of a phone, a tablet or a computer on the same
network. There is no account to create on the internet.

```mermaid
flowchart LR
    subgraph Devices
        usb[USB / serial]
        ble[Bluetooth]
        net[Network]
    end

    subgraph Server["Nexum+"]
        int[Integrations]
        core[Devices, limits<br>and general stop]
        auto[Automations]
        log[Log and history]
    end

    usb --> int
    ble --> int
    net --> int
    int <--> core
    core <--> auto
    core --> log
    core <-->|REST + WebSocket| ui[Web interface]
    core <-->|access tokens| other[Other programs]
```

- **Finds devices** over USB, Bluetooth and the network, and suggests the integration that drives each one.
- **One model for every device**: controls with a range, a limit and a safe value, and values that are read, whatever
  the device speaks underneath.
- **Stop everything**: one button, on every page, stops all devices and refuses commands until someone releases it.
- **Dashboards**: made by themselves at first, then yours to arrange, one or several.
- **Automations**: rules made in a visual editor or written in YAML, and scripts in JavaScript. Several run at the same
  time, and each shows the step under way and the next one, with the values it drew at random. Blueprints let you use an
  automation that someone shared: you only fill in your devices and your values.
- **Accounts and rights**: roles, and for each account or access token the devices it may drive, its own ceilings and an
  expiry date.
- **Log and history**: who sent which command, and the curves of what devices measured.
- **Sound where you choose**: a voice or a beep is heard on the server, in a browser, or on a speaker that an integration
  brings.
- **AI assistants**: an MCP server, off until you turn it on, lets an assistant see and drive devices within the rights of
  the MCP token you give it, a kind of token that works nowhere else. It can stop everything, never release the stop.
- **Community integrations**: support for more devices installs from the interface, without touching the server.
- **Updates itself** from the interface. If the new version does not start, the previous one comes back with its data.

<img src="docs/readme/automation.png" alt="An automation that runs: the step under way with its time left, and the next step with the duration drawn for it" width="688">

<sub>An automation that runs: the step under way, and the next one with the value it drew.</sub>

## Status

> [!WARNING]
> **In development.** Nexum+ may have bugs. Before any real use, try everything with the device off the body: each
> control, your limits, and **Stop everything**.

## Install

On Debian 12 or 13, or Raspberry Pi OS based on them, in 64-bit:

```sh
curl -fsSL https://github.com/rubtatex/nexum-plus/releases/latest/download/install.sh | sudo bash
```

It asks for the port of the interface, 80 by default, says what it will do, then installs Nexum+ and starts it. Nothing
is compiled. Open the address it shows: the first person who does becomes the administrator.

| | |
|---|---|
| Raspberry Pi | 3, 4, 5 or Zero 2 W |
| PC | A 64-bit Intel or AMD processor |
| Free space | 500 MB for the program, 200 MB for the data |

Run again, the same command updates Nexum+ or changes its port. With `| sudo bash -s -- --uninstall`, it removes it and
keeps your data. All of it is on the **[installation page](https://rubtatex.github.io/nexum-plus-docs/guide/install.html)**.

> [!IMPORTANT]
> Nexum+ is made for a home network and uses plain HTTP. Do not open it to the internet.

## Devices

Official integrations come with the server and are turned off until you enable them.

| Integration | Drives | Through |
|---|---|---|
| [Buttplug (Intiface)](https://rubtatex.github.io/nexum-plus-docs/integrations/buttplug.html) | Toys connected to Intiface | Network |
| [DG-LAB Coyote](https://rubtatex.github.io/nexum-plus-docs/integrations/dglab-coyote.html) | Coyote 2.0 and 3.0, e-stim | Bluetooth |
| [E-Stim Systems 2B](https://rubtatex.github.io/nexum-plus-docs/integrations/estim-2b.html) | E-stim box | Serial cable |
| [Erostek ET-312](https://rubtatex.github.io/nexum-plus-docs/integrations/et312.html) | ET-312 and ET-312B, e-stim | Serial cable |
| [SlvCtrl+ components](https://rubtatex.github.io/nexum-plus-docs/integrations/slvctrl-components.html) | Open-hardware components with their own board | USB |
| [ZC95](https://rubtatex.github.io/nexum-plus-docs/integrations/zc95.html) | E-stim box | Serial port |
| [Voices](https://rubtatex.github.io/nexum-plus-docs/integrations/voices.html) | Speech, on the audio outputs you choose | |
| [Virtual device](https://rubtatex.github.io/nexum-plus-docs/integrations/virtual.html) | Nothing: it simulates a box, to try the interface | |

Another device may have a community integration in the
[store](https://rubtatex.github.io/nexum-plus-docs/guide/community.html), or you can [write one](#write-an-integration).

## Safety

**Stop everything** is at the top of every page and asks nothing. It ends what is under way, brings each control to its
safe value, opens locks unless you chose otherwise, and refuses every command until someone releases it. It stays active
through a restart, a power cut and an update.

> [!CAUTION]
> A stop goes through the server, the cable or the radio, and the device. If one of them fails, the device may go on.
> Always keep a way to stop that does not depend on Nexum+.

What happens to each kind of control, and what Nexum+ cannot do, is on the
**[safety page](https://rubtatex.github.io/nexum-plus-docs/guide/safety.html)**. Read it before you connect a device.

## Write an integration

An integration is a folder with a manifest and one entry file, written against the SDK attached to each release.
The server gives it the serial ports, Bluetooth and the network; it gives back devices.

```json
{
  "id": "acme",
  "name": "Acme box",
  "description": "Two-channel boxes, over USB.",
  "version": "0.1.0",
  "apiVersion": 1
}
```

```ts
import { defineIntegration } from '@nexumplus/sdk';

export default defineIntegration({
  createFlow: (context) => new AcmeFlow(context),   // the questions asked when a device is added
  parseEntry,                                       // checks what was stored for it
  setup: ({ id, data, addDevice }) => {             // describes the device and answers its commands
    const box = new AcmeBox(data);
    const handle = addDevice(describeBox(id, data), {
      send: (command) => box.receive(command),
      stop: ({ keep }) => box.stop(keep),
    });
    handle.setAvailable(box.read());
    return () => box.close();
  },
});
```

| It can | Guide |
|---|---|
| Describe devices, their controls and their safe values | [Devices](https://rubtatex.github.io/nexum-plus-docs/develop/devices.html) |
| Use serial ports, Bluetooth and the network | [Transports](https://rubtatex.github.io/nexum-plus-docs/develop/transports.html) |
| Draw its own cards for the dashboards | [Cards](https://rubtatex.github.io/nexum-plus-docs/develop/cards.html) |
| Be tried without hardware | [Testing](https://rubtatex.github.io/nexum-plus-docs/develop/testing.html) |
| Be listed in the store | [Publishing](https://rubtatex.github.io/nexum-plus-docs/develop/publishing.html) |

[`integrations/virtual`](integrations/virtual) is a complete example.

> [!WARNING]
> An integration is code that runs inside the server, with everything the server can do. Install only what you trust.

## API

Everything the interface does goes through the same API, under `/api/v1`: REST for commands, one WebSocket for what
changes. Another program signs in with an API token, which carries the rights you tick and its own limits. Each server describes
its API in `/api/v1/openapi.json`.

```sh
curl -X POST http://nexum.local/api/v1/safety/stop -H "Authorization: Bearer $TOKEN"
```

See the **[API guide](https://rubtatex.github.io/nexum-plus-docs/develop/api.html)** and the
[live updates](https://rubtatex.github.io/nexum-plus-docs/develop/realtime.html).

## Development

You need [Node.js 26](https://nodejs.org) and npm 12.

```sh
git clone https://github.com/rubtatex/nexum-plus.git
cd nexum-plus
npm install
npm run dev
```

| Command | What it does |
|---|---|
| `npm run dev` | Interface on `http://localhost:5173`, server on port 8642, both restarted on changes |
| `npm run check` | Types, lint and tests |
| `npm run build` | Builds the server, the interface and the integrations |
| `npm start` | Runs what was built, on `http://localhost:8642` |

<details>
<summary><b>Where things are</b></summary>

| Path | Content |
|---|---|
| `packages/core` | The server: devices, general stop, automations, accounts, log, store, updates, API |
| `packages/app` | The web interface |
| `packages/sdk` | What integrations are written against |
| `integrations/` | The official integrations, one folder each |
| `packaging/` | The installer, the service and its start script |
| `docs/architecture.md` | How it is designed, and why |

</details>

## Documentation

Installing, devices, dashboards, automations, accounts, updates and writing integrations:
**[rubtatex.github.io/nexum-plus-docs](https://rubtatex.github.io/nexum-plus-docs/)**. What changed in each version is in
the [changelog](CHANGELOG.md).

## Related

- [nexum-plus-docs](https://github.com/rubtatex/nexum-plus-docs): the source of the documentation
- [nexum-plus-store](https://github.com/rubtatex/nexum-plus-store): the list of community integrations
- [SlvCtrl+](https://github.com/SlvCtrlPlus): the project Nexum+ started from, rewritten since

## Licence

[LGPL-3.0](COPYING.LESSER). What comes from other projects is in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
