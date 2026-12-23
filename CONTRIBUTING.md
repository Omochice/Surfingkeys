Thank you for willing to contribute on this project.

## Reporting issues

Please use below template to report issue, or you could click menu item from SurfingKeys icon in browser's tool bar.

```markdown
## Error details

SurfingKeys: 0.9.22

Browser: Mozilla/5.0 (Macintosh; Intel Mac OS X 10.12; rv:57.0) Gecko/20100101 Firefox/57.0

URL: <The_URL_Where_You_Find_The_Issue>

## Context

**Please replace this with a description of how you were using SurfingKeys.**
```

## Build

This project is a pnpm workspace and is built with [WXT](https://wxt.dev/). Install dependencies once with pnpm, then run a build script from the repository root.

```sh
pnpm install

pnpm build:prod                  # production build for Chromium based browsers
pnpm build:prod:firefox          # production build for Firefox

pnpm build:dev                   # development build for Chromium based browsers
pnpm build:dev:firefox           # development build for Firefox
```

Builds are emitted to `apps/extension/dist/<browser>-<manifest>`, for example `apps/extension/dist/chrome-mv3` or `apps/extension/dist/firefox-mv3`.

To produce a distributable archive instead of an unpacked build, use `pnpm zip` or `pnpm zip:firefox`.

## Develop

For an iterative workflow, run WXT in dev mode. It builds the extension, launches a browser with it loaded, and reloads on source changes.

```sh
pnpm dev                         # Chromium based browsers
pnpm dev:firefox                 # Firefox
```

A development build also reports its errors to a local collector.
Start it with `docker compose up -d`, then browse the records in Grafana at `http://localhost:3000` or follow `.otel/otel.jsonl`, where the collector appends one JSON object per record.

## Test and check

Run the test suites and static checks from the repository root before opening a pull request.

```sh
pnpm test                        # run unit tests across all packages
pnpm test:browser                # run tests that need a real browser (Chromium, Firefox)
pnpm coverage                    # run the full suite with a merged coverage report

pnpm check                       # run linting, formatting, and type checks
pnpm fmt                         # apply formatting fixes
```

`pnpm check` also enforces the main boundaries that the package READMEs describe.
`.oxlintrc.json` rejects import cycles, imports that cross a layer, raw runtime messaging in the engine, content and extension packages, and the `chrome` and `browser` globals in `@sk/core`, `@sk/common` and `@sk/log`.
A package exposes only the modules listed in the `exports` map of its `package.json`, so add an entry there when another package needs a new module.

## Load Extension

When you need to load a build manually rather than through `pnpm dev`:

1. Run one of the build scripts above.
2. Open the browser's extension page.

- For Chrome, this can be accessed through "chrome://extensions".

3. Disable any other Surfingkeys install (from a store or a previous unpacked build) to avoid conflicts.
4. Enable "Developer mode" then click "Load unpacked."
5. Navigate to the build output directory, such as `apps/extension/dist/chrome-mv3`.
