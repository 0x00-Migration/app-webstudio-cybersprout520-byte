#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORKSPACE=$(dirname "$ROOT")
APP="/work/$(basename "$ROOT")"
SIM="/work/app-sim-cybersprout520-byte"
STAGE="$ROOT/.build/webstudio-assemble"
BUILDER="ghcr.io/webstudio-community/builder@sha256:0181944ded220f03e3845480a649aa3f05f0e345006629f8965588784de99c03"
PUBLISHER="ghcr.io/webstudio-community/webstudio-publisher@sha256:6fd333cb14edf43ee442c952782215b7ef9797715c0c39fb30d0f9da15216e56"
SILO="pgsty/silo:RELEASE.2026-10-18T00-00-00Z"
POSTGREST="postgrest/postgrest:v12.2.0"

mkdir -p "$STAGE" "$ROOT/assets"

cleanup() {
  docker rm -f webstudio-builder-copy webstudio-publisher-copy webstudio-silo-copy webstudio-postgrest-copy >/dev/null 2>&1 || true
}
trap cleanup EXIT

if [ ! -f "$STAGE/builder.tar" ]; then
  MSYS_NO_PATHCONV=1 docker run --rm --platform linux/amd64 -v "$STAGE:/out" --entrypoint tar "$BUILDER" -cf /out/builder.tar /app /usr/local/lib/node_modules/npm
fi

docker create --name webstudio-publisher-copy --platform linux/amd64 "$PUBLISHER" >/dev/null
docker cp webstudio-publisher-copy:/app/server.mjs "$STAGE/publisher-server.mjs"
docker rm -f webstudio-publisher-copy >/dev/null

docker create --name webstudio-silo-copy --platform linux/amd64 "$SILO" >/dev/null
docker cp webstudio-silo-copy:/usr/bin/silo "$STAGE/silo"
docker cp webstudio-silo-copy:/usr/bin/mcli "$STAGE/mcli"
docker rm -f webstudio-silo-copy >/dev/null

docker create --name webstudio-postgrest-copy --platform linux/amd64 "$POSTGREST" >/dev/null
docker cp webstudio-postgrest-copy:/bin/postgrest "$STAGE/postgrest"
docker rm -f webstudio-postgrest-copy >/dev/null

MSYS_NO_PATHCONV=1 docker run --rm --platform linux/amd64 \
  -v "$WORKSPACE:/work" --workdir "$APP" node:22-bookworm sh -c '
set -eu
rm -rf /tmp/webstudio-bundle /tmp/webstudio-sim /tmp/webstudio-bundle.tar.gz
mkdir -p /tmp/webstudio-bundle /tmp/webstudio-sim
tar -xf .build/webstudio-assemble/builder.tar -C /tmp/webstudio-bundle
mv /tmp/webstudio-bundle/app /tmp/webstudio-bundle/builder
mkdir -p /tmp/webstudio-bundle/runtime/bin /tmp/webstudio-bundle/runtime/lib/node_modules
mv /tmp/webstudio-bundle/usr/local/lib/node_modules/npm /tmp/webstudio-bundle/runtime/lib/node_modules/npm
rm -rf /tmp/webstudio-bundle/usr
cat /work/app-sim-cybersprout520-byte/assets/sim-bundle.tar.gz.part* | tar -xzf - -C /tmp/webstudio-sim ./postgres ./runtime/bin/node ./runtime/lib
mv /tmp/webstudio-sim/postgres /tmp/webstudio-bundle/postgres
cp /tmp/webstudio-sim/runtime/bin/node /tmp/webstudio-bundle/runtime/bin/node
cp -R /tmp/webstudio-sim/runtime/lib/. /tmp/webstudio-bundle/runtime/lib/
mkdir -p /tmp/webstudio-bundle/postgrest /tmp/webstudio-bundle/silo
cp .build/webstudio-assemble/postgrest /tmp/webstudio-bundle/postgrest/postgrest
cp .build/webstudio-assemble/silo /tmp/webstudio-bundle/silo/silo
cp .build/webstudio-assemble/mcli /tmp/webstudio-bundle/silo/mcli
mkdir -p /tmp/webstudio-bundle/publisher
cp .build/webstudio-assemble/publisher-server.mjs /tmp/webstudio-bundle/publisher/server.mjs
node scripts/patch-publisher.mjs /tmp/webstudio-bundle
printf '#!/bin/sh\nexec "$(dirname "$0")/node" "$(dirname "$0")/../lib/node_modules/npm/bin/npm-cli.js" "$@"\n' > /tmp/webstudio-bundle/runtime/bin/npm
printf '#!/bin/sh\nexec "$(dirname "$0")/node" "$(dirname "$0")/../lib/node_modules/npm/bin/npx-cli.js" "$@"\n' > /tmp/webstudio-bundle/runtime/bin/npx
chmod 755 /tmp/webstudio-bundle/runtime/bin/node /tmp/webstudio-bundle/runtime/bin/npm /tmp/webstudio-bundle/runtime/bin/npx /tmp/webstudio-bundle/postgrest/postgrest /tmp/webstudio-bundle/silo/silo /tmp/webstudio-bundle/silo/mcli
for f in /tmp/webstudio-bundle/postgres/bin/*; do chmod 755 "$f"; done
rm -rf /tmp/webstudio-overlay
mkdir -p /tmp/webstudio-overlay/postgres/bin /tmp/webstudio-overlay/builder/build/server /tmp/webstudio-overlay/runtime/bin
cp /tmp/webstudio-bundle/postgres/bin/postgres /tmp/webstudio-overlay/postgres/bin/postgres
cp /tmp/webstudio-bundle/builder/server.js /tmp/webstudio-overlay/builder/server.js
cp /tmp/webstudio-bundle/builder/build/server/index.js /tmp/webstudio-overlay/builder/build/server/index.js
printf '#!/bin/sh\nexec "$(dirname "$0")/node" "$(dirname "$0")/../lib/node_modules/npm/bin/npm-cli.js" "$@"\n' > /tmp/webstudio-overlay/runtime/bin/npm
printf '#!/bin/sh\nexec "$(dirname "$0")/node" "$(dirname "$0")/../lib/node_modules/npm/bin/npx-cli.js" "$@"\n' > /tmp/webstudio-overlay/runtime/bin/npx
chmod 755 /tmp/webstudio-overlay/runtime/bin/npm /tmp/webstudio-overlay/runtime/bin/npx
node -e "const fs=require(\"fs\");const p=\"/tmp/webstudio-overlay/postgres/bin/postgres\";const a=\"/usr/share/postgresql/17\";const c=\"/tmp/acde-pg17-share-dir\";if(a.length!==c.length)throw new Error(\"path length\");let s=fs.readFileSync(p).toString(\"latin1\");s=s.split(a).join(c);fs.writeFileSync(p,Buffer.from(s,\"latin1\"));const b=\"/tmp/webstudio-overlay/builder/server.js\";let t=fs.readFileSync(b,\"utf8\");t=t.replace(\"import { pathToFileURL } from \\\"node:url\\\";\",\"import { pathToFileURL, fileURLToPath } from \\\"node:url\\\";\");t=t.replace(\"const BUILD_PATH = \\\"/app/build/server/index.js\\\";\",\"const BUILD_PATH = fileURLToPath(new URL(\\\"./build/server/index.js\\\", import.meta.url));\");fs.writeFileSync(b,t);const q=\"/tmp/webstudio-overlay/builder/build/server/index.js\";let u=fs.readFileSync(q,\"utf8\");const needle=\"if (request2.headers.get(\\\"sec-fetch-mode\\\") !== \\\"navigate\\\") {\";if(!u.includes(needle))throw new Error(\"csrf loader pattern missing\");u=u.replace(needle,\"if (false) {\");fs.writeFileSync(q,u);"
rm -f assets/webstudio-overlay.tar.gz
tar -czf assets/webstudio-overlay.tar.gz -C /tmp/webstudio-overlay .
rm -f assets/webstudio-bundle.tar.gz assets/webstudio-bundle.tar.gz.part*
tar -czf /tmp/webstudio-bundle.tar.gz -C /tmp/webstudio-bundle .
split -b 52428800 -d -a 3 /tmp/webstudio-bundle.tar.gz assets/webstudio-bundle.tar.gz.part
' "$SIM"
