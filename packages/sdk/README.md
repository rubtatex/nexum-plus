# @nexumplus/sdk

What an integration of [Nexum+](https://github.com/rubtatex/nexum-plus) is written against. It is attached to each release of the
server as `nexumplus-sdk-<version>.tgz`, and is not on npm:

```sh
npm install --save-dev https://github.com/rubtatex/nexum-plus/releases/download/v<server>/nexumplus-sdk-<version>.tgz
```

It needs Node 26, and `@types/node` for its types.

| Import                    | Content                                                                        |
| ------------------------- | ------------------------------------------------------------------------------ |
| `@nexumplus/sdk`          | `defineIntegration`, the types of devices, flows and entries, and the helpers  |
| `@nexumplus/sdk/card`     | Types of a card drawn by JavaScript                                            |
| `@nexumplus/sdk/testing`  | A serial port, a Bluetooth device, outputs and so on that stand in for real ones |
| `@nexumplus/sdk/pack`     | What makes and reads the archive of an integration                             |

An integration carries its own copy of what it uses: bundle it into `dist/`, as `node_modules` is not accepted. Then
`npx nexumplus-pack . out` makes the archive to attach to a release. The guide is `integrations/README.md` in the repository of the server.

## What is stable

Everything these four imports export, with its types, and what the comments say of it. Not the files behind them, nor the text of
errors: compare their `code`. The version follows [semantic versioning](https://semver.org):

- **Third number**: a repair. Nothing to do.
- **Second number**: something was added. What was written before keeps working, on this server and later ones. A new kind of
  capability, a new optional field or a new error code is an addition: have a default case.
- **First number**: something an integration must follow. It is `SDK_API_VERSION`, which the manifest repeats as `apiVersion`, and a server
  only accepts the one it has. Whatever is to disappear is first marked `@deprecated`, for at least one version of the server.

What was added since 1.0 is not there on an earlier server of the same `apiVersion`. The SDK an integration carries is its own, so its
helpers always work; what the server gives (`entry`, `serial`, `bluetooth`…) is that of the server: look whether a later member is there before using it.

| Version | Added                                                                                              |
| ------- | -------------------------------------------------------------------------------------------------- |
| 1.1     | `audio` of an entry, with its types and `AudioError`; `playsAudio` of a device; `FakeAudio`; `isPersonOnly` of a capability |
