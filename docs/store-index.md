# The list of community integrations

One JSON file in a GitHub repository, `index.json` on the default branch of `rubtatex/nexum-plus-store` unless
`NEXUM_STORE_INDEX` says otherwise. Being in it means accepted in the list, not audited.
[`store/index.example.json`](store/index.example.json) is an example.

```json
{
  "schemaVersion": 1,
  "integrations": [
    {
      "id": "acme",
      "repository": "someone/nexum-acme",
      "name": "Acme box",
      "description": "Two-channel boxes, over USB.",
      "digests": { "1.4.0": "sha256:<64 hexadecimal digits>" }
    }
  ]
}
```

| Field         | Content                                                                                               |
| ------------- | ----------------------------------------------------------------------------------------------------- |
| `id`          | That of its manifest. An archive with another one is refused                                          |
| `repository`  | `owner/name` on GitHub, and no address                                                                |
| `name`        | In English, 256 characters at most                                                                    |
| `description` | Optional. Same                                                                                        |
| `digests`     | Optional. SHA-256 of the archive of some versions: any other archive is refused for them. A version that is not there is accepted without this check |

Versions are not in it: each server asks the repositories of what it has installed.

- Unknown fields are ignored, so that some can be added without a new `schemaVersion`.
- An entry that cannot be used is left out, and counted in `index.ignored`. The others stay. So is the second entry
  with the same `id`, and what comes after the thousandth.
- `schemaVersion` changes only when an older server would misread the file. It then says `unsupported`, and keeps the last
  list it could read.
- 1 MiB at most.

What is recognised by discovery is not in the list: a server recommends only what it has installed.

## Trying the store without GitHub

A small server stands for GitHub, from a folder, on this machine only. After `npm install`:

```sh
node --conditions=development scripts/store-samples.mjs <folder>   # samples, and archives that must be refused
node scripts/fake-github.mjs <folder> 8700
```

Then, in another terminal, with a data folder of its own:

```sh
NEXUM_DEV_GITHUB=http://127.0.0.1:8700 NEXUM_DATA_PATH=<data> NEXUM_HOST=127.0.0.1 NEXUM_PORT=8701 npm start
```

The server says at start that it uses this address, and then asks nothing of GitHub.

| Repository                 | Content                                                                                |
| -------------------------- | -------------------------------------------------------------------------------------- |
| `nexum-samples/wave`       | In the list. A simulated device; version 2.0.0 renames a capability, adds one and a card |
| `nexum-samples/failing`    | Its version 2.0.0 does not load                                                        |
| `nexum-attacks/<reason>`   | One release each, which must be refused, except `says-official`: refused only because the list has it under another id |

The folder is read at each request:

- `repos/<owner>/<name>/latest` holds the tag of the latest release: write `v2.0.0` in it to publish the second version;
- `control.json`: `{ "offline": true }` cuts the connection, `{ "rateLimited": true }` refuses like GitHub after 60
  requests in an hour;
- `index.json` is the list, whatever `NEXUM_STORE_INDEX` says.

Blueprints are read from the same folder: `repos/<owner>/<name>/files/<branch>/<path>` is
`https://github.com/<owner>/<name>/blob/<branch>/<path>`, and `gists/<id>/` holds the files of
`https://gist.github.com/<user>/<id>`.
