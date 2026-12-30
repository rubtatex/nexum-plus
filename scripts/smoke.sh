#!/bin/bash
# Starts the archive of a release in a temporary folder, through its start script, and checks that it answers and that its native
# libraries load: scripts/smoke.sh <archive>
# shellcheck disable=SC2016 # what is between quotes is JavaScript
set -euo pipefail

folder=$(mktemp -d)
server=''
finish() {
  if [ -n "$server" ]; then kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi
  rm -rf -- "${folder:?}"
}
trap finish EXIT

mkdir -p "$folder/unpacked" "$folder/versions" "$folder/data"
tar -xzf "$1" -C "$folder/unpacked"
version=$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$folder/unpacked/release.json" | head -n 1)
mv "$folder/unpacked" "$folder/versions/$version"
echo "$version" >"$folder/versions/current"
node=$folder/versions/$version/bin/node

(
  cd "$folder/versions/$version"
  "$node" -e 'for (const name of ["@serialport/bindings-cpp", "@stoprocent/bluetooth-hci-socket", "usb"]) { require(name); console.log(`${name} loads`); }'
)
export NEXUM_VERSIONS_PATH=$folder/versions NEXUM_DATA_PATH=$folder/data NEXUM_HOST=127.0.0.1 NEXUM_PORT=${NEXUM_PORT:-8759}
sh "$folder/versions/$version/packaging/run" &
server=$!
"$node" -e '
  const get = (path) => fetch(`http://127.0.0.1:${process.env.NEXUM_PORT}${path}`);
  (async () => {
    for (let tries = 1; ; tries += 1) {
      try {
        const [page, api] = [await get("/"), await get("/api/v1/openapi.json")];
        if (page.ok && api.ok && (await page.text()).includes("<!doctype html")) return console.log("It answers");
        throw new Error(`answered ${page.status} and ${api.status}`);
      } catch (error) {
        if (tries === 60) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  })();'
kill -0 "$server"
