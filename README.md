# Webstudio for Dopame OS

## Upstream

- Builder: `ghcr.io/webstudio-community/builder@sha256:0181944ded220f03e3845480a649aa3f05f0e345006629f8965588784de99c03`
- Publisher: `ghcr.io/webstudio-community/webstudio-publisher@sha256:6fd333cb14edf43ee442c952782215b7ef9797715c0c39fb30d0f9da15216e56`
- Self-host stack: https://github.com/webstudio-community/webstudio-self-host
- Licence: AGPL-3.0 for the builder; component licences are preserved in `LICENSE` and `NOTICE`.

## Architecture

This app packages the official Webstudio builder and publisher as a self-contained local runtime:

- `server.js` starts the runtime, exposes `/api/dopame/health`, and proxies builder, canvas and published-site traffic.
- `src/assets.js` extracts the bundled Linux runtime into `ACDE_APP_DATA/runtime/webstudio` and applies the reproducibility overlay.
- `src/services.js` starts PostgreSQL, PostgREST, Silo object storage, the Webstudio builder and the publisher.
- `src/proxy.js` routes `acde.local` to the builder, `p-<project>.acde.local` to the project canvas, and `<site>.acde.local` to the publisher proxy.
- PostgreSQL, PostgREST, Silo, builder and publisher use PID-derived loopback ports.
- Mutable state, uploaded assets, published sites, build workspaces and secrets stay under `ACDE_APP_DATA`.

### Shipped components

- Webstudio builder and matching CLI from the official builder image.
- Webstudio publisher from the official publisher image.
- Node.js `24.22.3` and npm `10.8.2`.
- PostgreSQL `17.12`, PostgREST `12.2.0`, Silo `RELEASE.2026-10-18T00-00-00Z`.
- Local S3-compatible asset storage and static-site hosting.

### Local login

The app uses Webstudio's built-in secret login:

- Email: `admin@example.com`
- Password: the generated `authSecret` in `ACDE_APP_DATA/secrets.json`

No external account, OAuth provider, database, cache or object store is required.

## Core feature verification

1. **Local login** — secret login opens the Webstudio dashboard.
2. **Project editing** — create a project and add text, image, button and link components.
3. **Live styles** — component style changes update the canvas immediately.
4. **Multiple pages** — create a second page and link it from the first page.
5. **Static export** — publish a static site; the publisher generates HTML, JavaScript, CSS and sitemap files and serves them through the app proxy.
6. **Persistence** — projects, pages, assets and published output remain under `ACDE_APP_DATA` across restarts.

Static publishing uses the bundled Webstudio CLI and npm. The first publish may download project dependencies from npm; subsequent publishes reuse the installed workspace.

## Manager AI

- The builder exposes named tabs, dialogs, fields, buttons, links and canvas controls.
- The gateway health state is available as JSON at `/api/dopame/health`.
- The publisher exposes static publishing through the normal Webstudio Publish UI.

## Validation performed

- Fresh Linux startup with PostgreSQL, PostgREST, Silo, builder and publisher.
- Secret login and dashboard access.
- Blank project creation.
- Heading, paragraph, image, button and link insertion.
- Live text and style editing.
- Second-page creation and navigation.
- Static publish producing two prerendered HTML documents.
- Published home page, second page and static asset requests returning HTTP 200.

## Build

```bash
bun install
acdev check --platform linux
acdev build
```

For a one-command local install after cloning, run `sh install.sh`.

To reproduce the bundled runtime from the pinned upstream images:

```bash
bash scripts/assemble-bundle-linux.sh
```

The package targets Linux x86_64. Docker is used only during development packaging; the delivered app does not require Docker.
