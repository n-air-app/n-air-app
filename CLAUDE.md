# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

N Air is an Electron-based desktop streaming application for niconico live streaming, forked from Streamlabs OBS. It combines Vue.js frontend with native OBS streaming capabilities, specifically tailored for Japanese live streaming needs.

**Tech Stack:** Electron 44.11.5, Vue.js 3.5.45, TypeScript 6.0.3, official OBS 30.2.3 bridge, Webpack 5

**OSN removal status:** The working tree uses the official-only bridge for product
loading, startup, E2E and packaging. `package.json` / `pnpm-lock.yaml` no longer
include `obs-studio-node` / `crash-handler`; the legacy `postinstall` and
`additional/additional.json` / `additional/main.mjs` are removed. OBS types/enums
are app-owned, without OSN declaration imports. Normal start/channel/dev commands
use `bin/start-bridge.js`, and test commands use verified official E2E staging.
On 2026-11-18, root/bin frozen-lockfile installs, all 41 CTest tests,
142 app suites (2229 tests), 10 bin suites (461 tests), 17 bin integration tests,
and the staged E2E/API suite passed after merging n-air_development.
E2E reported 58 passed, 1 skipped and 1 todo; the custom streaming test also
returned without streaming because credentials were absent.
A fresh offline setup and strict build verified 1881 assets with releaseReady true.
Post-merge production assets and an unsigned local installer were generated;
the unpacked packaged app passed isolated startup, 24 source types, main/child
windows and normal shutdown. Installation/UAC, real streaming, hosted CI,
default Node 24 and full native acceptance remain unverified.
Intermittent Windows file replacement failures remain unresolved despite
the successful full run and five focused settings-save repetitions. Existing provenance
mismatches must remain visible; preserve inputs/build trees and never rewrite receipts.
Strict official packages use `licenseReview.releaseReady: true`; development stages remain non-publishable. Use the `native:*` workflow
below to prepare/build the prerequisites for normal startup and testing.
Historical restoration is documented in [docs/obs-osn-restore.md](docs/obs-osn-restore.md);
it is not a supported fallback or an instruction to reinstall OSN alone.

## Development Commands

**Setup:**

```bash
# Install dependencies (requires GitHub Personal Access Token for @n-air-app packages)
npm login --scope=@n-air-app --registry=https://npm.pkg.github.com
pnpm install
pnpm install --dir bin --ignore-workspace  # Independent bin project; required for pnpm start
```

**Worktrees:** Each git worktree is an independent directory and does not share `node_modules` with the main working tree. Always run `pnpm install` (and `pnpm install --dir bin`) immediately after creating a worktree before building or running the app. When using Claude Code, call `EnterWorktree({ path })` to switch the session's cwd into the worktree (avoids needing `Set-Location` on every subsequent command).

**Development:**

```bash
pnpm run compile    # Build development assets
pnpm start          # Auto-select stable/unstable through the verified bridge launcher
pnpm dev            # Development mode with hot reload (webpack dev server + electron)
pnpm run watch      # Watch mode compilation
pnpm run native:setup # Prepare/select official prebuilt OBS 30.2.3 (experimental; Windows x64; no OBS build)
pnpm run native:compile # Build native bridge/Windows addon and refresh development stage (no app build)
pnpm run native:test # Run CTest against the built native bridge (no build/download)
pnpm run native:clear # Delete current default native inputs, builds and stages
```

**Native reset:** `pnpm run native:clear --dry-run` lists targets without modifying them.
`native:clear` → `native:setup` → `native:compile` resets the default native
generation paths, acquires inputs/SDKs and produces binaries again.
Clear deletes those paths, including receipts, stage/E2E contents and the entire
generated `CMakeUserPresets.json`; it does not archive or interpret their contents.
This explicit reset is an exception to normal evidence preservation.
Stop N Air, setup, builds and tests first. Do not run start/setup/build/test/clear concurrently.
Legacy/custom generation paths are not handled. `node_modules`, `bundles`,
`dist` and normal N Air user data are outside the targets.
See [target details](docs/obs-bridge-packaging.md#native生成物のクリア).

**OBS bridge:** Run `pnpm run native:setup` → `pnpm run native:compile` → `pnpm run compile` → `pnpm start`.
Setup acquires/reuses verified inputs and generates local presets, without building.
Setup selects a preset and binary directory in `.local/obs-bridge-selection.json` only after succeeding.
The only bridge supplier is official prebuilt OBS 30.2.3, using `obs-bridge-official`,
with Node setup defaults `.local/obs-official-node-30.2.3-inputs` and
`.local/obs-official-node-build/build-official-30.2.3-ninja`.
The old `.local/obs-official-30.2.3-inputs` and
`native/obs-bridge/build-official-30.2.3-ninja` trees remain preserved; never rewrite their receipts.
`native:setup`, `native:compile`, and `native:test` execute Node implementations,
including acquisition and RTVC/Spout deployment, not PowerShell wrappers.
Development setup/compile reuse complete Node-generation inputs when fixed manifests,
saved input/build ownership and toolchain paths match; script changes alone do not
require clearing or reacquiring them. Legacy PowerShell generations remain unsupported.
Strict packaging still requires current provenance recipes; preserve historical receipts.
CLI flags are kebab-case (`--preset-name`, `--inputs-directory`, `--binary-directory`,
`--offline`, `--test-regex`), with former PascalCase aliases retained where applicable.
Offline Node setup, strict/development builds, staged E2E and local packaged
startup passed on 2026-11-18; installation and full release acceptance remain unverified.
App font enumeration WPF and explicitly consented capture-hardware record fixtures still require PowerShell.
The Streamlabs portable/mux and source-built upstream bridge configurations are removed.
A failed setup leaves the previous selection unchanged. Product startup and packaging
support only the official bridge; explicit `osn` and unknown backend values are rejected.
Normal start/channel/dev commands use the verified bridge launcher; test commands
use official E2E staging, not direct Electron or an unstaged test runner.
Compile configures/builds the selected preset, refreshes `.local/obs-bridge-stage/resources/obs-bridge`
from a separate `<build>/development-runtime`, and does not build app assets.
The development runtime is initialized from the prepared official runtime once; subsequent
builds copy changed plugin DLLs and repository-owned plugin locales/source/license
assets, without full external input scans or receipt updates.
Development manifests use `development: true` and are rejected by packaged/public APIs.
Direct packaging from a local build requires `OBS_BRIDGE_DEVELOPMENT=OFF`.
The normal upload workflow instead verifies the existing development build outputs as described below. Setup/compile never run tests.
`pnpm run compile` first reuses the local development stage or installs the pinned prebuilt into that stage
before building N Air Webpack assets. Until a prebuilt is pinned, run `native:setup` → `native:compile`.
`native:upload` reuses the selected `native:compile` outputs, assembles a strict runtime in a temporary directory and verifies it without recompiling or changing saved receipts;
successful upload updates the download settings; `--dry-run` creates and verifies the archive without uploading or changing the pin. See
[prebuilt distribution](docs/obs-bridge-prebuilt.md).
Start uses the same stage without downloading, never loading from the build directory. Electron main
verifies all staged/package assets before loading native code and supplies the verified
paths to the main renderer. `--check-only` instead verifies in the launcher.
A backend respawn revalidates the package; the first spawn reuses startup verification.
Initial startup, a stage without a receipt, or a different selected build directory creates a fresh stage.
Native build changes in the same directory are applied by `native:compile` or `pnpm start --refresh-stage`.
`pnpm start --build-directory path` must match the official setup selection;
`pnpm start --check-only` verifies without launching or creating a profile.
`pnpm start --node-directory path` selects the directory containing the supported Windows x64 Node executable.
Startup options use kebab-case flags in `bin/start-bridge.js`; the old PowerShell startup scripts and `native:start` entry are removed.
Development staging has no persistent lock. Stop N Air and tests before refreshing or clearing the stage.
If stage verification fails or an update is interrupted, rerun `pnpm run native:compile` to repair generated stage files.
No previous runtime is used as a fallback.
A staged, pinned prebuilt can be used for app startup without local setup; no old supplier is supported.
Bridge E2E and packaging also use the official runtime only; an explicit packaging build path does not restore old suppliers.
An explicit packaging/E2E build path can be verified independently of the selection file.
Local native compile/test and startup using a local build require a valid official selection and matching paths/presets.
Official parity and full runtime acceptance remain incomplete; publication permission does not establish runtime acceptance.
Changed hashed recipes/verifiers can invalidate existing provenance. Preserve inputs/build trees before fresh setup;
never rewrite ownership receipts or repair runtime bytes to bypass verification.
The 2026-11-09 configure provenance failure is historical; fresh independent
inputs/build and a new local package passed limited acceptance on 2026-11-18.
Third-party VST editor behavior remains unverified. Existing `dist` is not the latest tested package.
Start uses verified staged build products (no build/download), launches the app, and uses normal N Air saved data by default (including writes).
To isolate data, use `pnpm start --profile-path path`; the actual userData directory is `path/nair-client`.
An inherited `NAIR_CACHE_DIR` is ignored unless `--profile-path` is specified.
The separate, app-owned `nair_windows.node` is mandatory for hotkeys and the
desktop-wide screen color picker in every startup mode. Main and renderer use only
this addon; missing paths or load failures are errors, with no legacy key/color fallback.
Development stage, packaging and E2E require the addon in the hashed manifest and
set `NAIR_WINDOWS_ADDON` to its verified staged/package absolute path, overriding
inherited values. `--windows-native` remains a compatibility no-op.
`color-picker` / `node-libuiohook` dependencies are removed from `package.json`
and `pnpm-lock.yaml`; the manifest/lockfile removal is implemented.
Root/bin frozen-lockfile installs succeeded on 2026-11-18 after the earlier
Electron `default_app.asar` EBUSY failure; this was not a new-machine clean install.
Historical opt-in desktop tests do not establish acceptance of the mandatory default:
The 2026-11-10 native rebuild and focused Windows/Electron tests succeeded;
The 2026-11-18 full E2E and new local packaged startup passed; installation,
external streaming and full product runtime acceptance remain unverified.
Font enumeration and file metadata use Windows WPF and JS in all startup modes,
without font-manager/node-fontinfo native binaries. Windows PowerShell/WPF is required
for the installed font selector.
Startup replaces the old crash-handler with main-process renderer monitoring
and local-only backend minidumps under userData/CrashDumps/obs-backend.
There is no legacy crash-handler startup branch. Backend dumps and raw logs may contain credentials:
never upload/share them and delete them after investigation. Forced termination does not generate a dump.
After compiling, `native:test` runs all CTest tests serially
with failure output and fails if no tests are found, without downloading or building.
Use `--test-regex '^transport$'` to select tests; `--preset-name` must match the official setup selection.
For individual rebuilds/tests, VS Code CMake Tools is also available.
`compile` prepares the development runtime and builds Webpack assets without compiling native code.
The official bridge build requires the separately installed
MSVC v143 14.44.35207 (VS 2022 17.14 family) toolset on a VS 2026 (18.x) host,
Windows SDK 10.0.26100.0 and VS-bundled CMake >= 4.1.0.
Setup refuses other hosts and unverified newer toolsets. Native CI jobs use
`windows-2025-vs2026`; setup still verifies the exact pinned MSVC/SDK and VS-bundled CMake.
E2E uses development compilation; packaging configures `OBS_BRIDGE_DEVELOPMENT=OFF`
with the selected verified toolchain. Actual hosted-runner execution remains unverified.
Setup-generated inputs and local presets are not committed. See [docs/obs-bridge-packaging.md](docs/obs-bridge-packaging.md).

**Build & Package:**

```bash
pnpm run compile:production     # Production build
pnpm run package:local          # Local package using the pinned strict ZIP
pnpm run package                # Stable distribution using the same pinned strict ZIP
pnpm run package:public-unstable  # Unstable distribution from a verified strict official build
pnpm run install:dist            # Install + launch whatever installer is already in dist/ unattended (any package:* output)
pnpm run package:local:install   # compile:production + package:local + install:dist chained
```

> **Note:** `install:dist` and `package:local:install` show a UAC elevation prompt once (the NSIS installer requires `perMachine: true`), so they cannot run fully unattended in CI or a background agent session — only run them when a human is present to click through the UAC prompt.

Packaging verifies and stages the pinned strict ZIP shared with development, without building native products.
Set `NAIR_OBS_BRIDGE_BUILD` to explicitly package a verified local strict build (for example, in CI).
Public and internal configurations and the release script require a strict official
package with `licenseReview.releaseReady: true`; development packages remain rejected.
Local packaging never enables publication. Input/component receipts are unchanged.
RTVC is acquired independently with pinned hashes; Spout helpers/locales come from
pinned plugin/SDK sources, never the installed OSN package.
Motion transition now builds directly from repository-managed CatxFish upstream
sources in `native/obs-bridge/plugins/motion/source`, retaining N Air's saved ID,
settings/defaults and public OBS API compatibility. It no longer acquires a
Streamlabs Motion checkout or derives patched sources. Spout input and NDI now
also build from repository-managed upstream sources; their `inputs.json` and
plugin READMEs define the origins and adaptations. Spout2 SDK is acquired independently;
NDI Runtime remains external. Historical inputs/derived sources/receipts are preserved.
The obsolete Streamlabs parent manifest/acquisition/gitlink verification is removed;
plugin origin schema 3 binds repository providers without parent metadata. Old strict
provenance is not rewritten or accepted as the new origin.
Preview PNGs and their licenses are repository-owned under official/preview-resources;
setup validates/copies them without network acquisition. Manifest URLs are provenance only.
Development compilation, plugin lifecycle and synthetic video/audio reception tests
passed. An explicitly authorized real camera recording/decode and camera-to-Spout
120-frame pixel comparison passed without retaining images. N Air startup, source
selection/settings and graceful shutdown were exercised with an isolated profile.
Fresh strict packaging and isolated unpacked startup passed on 2026-11-18.
Visual preview parity, real external sender/CUSTOMCAST interoperability and long-duration operation
remain unverified. See [docs/obs-bridge-packaging.md](docs/obs-bridge-packaging.md).

**Documentation map:**

- [Development guide](docs/development.md#ビルド起動検証の手順): current setup/build/start commands,
  command boundaries and whole-app versus individual build workflow.
- [Bridge architecture and packaging](docs/obs-bridge-packaging.md): supported runtime,
  ownership, plugins, development/strict separation and provenance constraints.
- [Validation plan](docs/nair-obs-validation-plan.md): dated evidence, open acceptance items
  and test coverage limits. Historical failures are not current setup instructions.

There is no combined whole-build script or per-plugin pnpm build command yet.
Run native:compile then compile; CMake Tools can build individual configured targets,
but use native:compile to refresh the normal startup stage before product validation.
OSN-named facade APIs still serve current app callers; names alone do not justify removal.
Backend disconnection invalidates the session and handles; automatic backend recovery,
operation retry and streaming/recording resume are not implemented. End-to-end failure
notification and app shutdown remain a separate acceptance item.

**Testing:**

```bash
pnpm test           # i18n + test TypeScript compile + verified official E2E/API staging
pnpm run native:test:e2e # Selected bridge E2E/API suite (same checks; supports --test-name-pattern)
pnpm run native:test # Native bridge CTest (uses existing build)
pnpm run test:unit  # Unit tests (Jest for app + bin)
pnpm run test:unit:app  # Jest tests for app only
pnpm run test:unit:bin  # bin/ type check + Jest + integration tests (node:test)
pnpm screentest     # Visual regression tests
```

> **Note:** `pnpm test` runs the full suite (i18n + tsc + node:test) and is slow. For day-to-day development, prefer `pnpm run test:unit:app`. For TypeScript type checking (including `.vue` files), run `pnpm run typecheck` separately.

**Code Quality:**

```bash
pnpm lint           # ESLint + Stylelint
pnpm format         # ESLint fix + Stylelint fix + sort-package-json
```

## Architecture

**Service Layer:** Singleton services with RxJS reactive state management, dependency injection pattern. Services located in `app/services/`

**Service Registration:** All services must be registered in `app/app-services.ts`. Forgetting to add a new service here causes a runtime error (`Service not found: XxxService`) when the service is first accessed via `@Inject`, which can cause unexpected crash loops (e.g., OBS output signal callbacks retrying on exception).

**Vue Components:**

- `app/components/nicolive-area/` - Niconico-specific UI
- `app/components/obs/` - OBS integration components
- `app/components/shared/` - Reusable components
- `app/components/windows/` - Window management

**OBS Integration:** App-owned synchronous types/enums in `app/obs/compatibility-contract.ts`
and `compatibility-values.ts`, exposed through `obs/api` in the renderer. The communication-only
`obs_bridge.node` talks to separate `obs_backend.exe` / official libobs; the main
window owns the backend and child windows use reference/service RPC.

**Multi-Window Architecture:** Main window + child windows with IPC communication via Electron Remote

**Niconico Features:** Live comment system, program management, user auth, voice synthesis (N Voice, VOICEVOX), custom cast support

## Key Development Patterns

**Import Paths:** Uses TypeScript path mapping with `baseUrl: "./app"` - import from app root without relative paths

**Decorators:** Vue components use `defineComponent` (Options API) — no class-based decorators. Service layer uses custom decorators (`@Inject`, `@mutation`, `@ServiceHelper`, `@shortcut`, `@InitAfter`) via experimentalDecorators. See [docs/decorators.md](docs/decorators.md).

**State Management:** RxJS Subjects/BehaviorSubjects in services. `StatefulService<T>` uses Vuex 4 for cross-process state sync; plain `Service` does not.

**Window Communication:** Use `@electron/remote` for IPC between main and renderer processes. Electron 44 no longer exports `clipboard` to renderers; access it through `@electron/remote` and await asynchronous reads.

## Testing Setup

**Unit Tests:** Jest with the Node.js environment by default; DOM-dependent renderer tests opt into jsdom
**E2E Tests:** Custom WebDriver wrapper with Electron ChromeDriver
**Test Location:** Tests in `test/` directory, compiled to `test-dist/`

## Build System

**Webpack Config:** Multiple entry points (renderer, updater), TypeScript + Vue SFC support
**Asset Handling:** Fonts, images, media files processed through webpack loaders
**Development:** Hot reload via webpack-dev-server on port 8080

## Internationalization

**Location:** `app/i18n/` with Japanese/English support
**Validation:** Pre-commit hook runs i18n integrity checks
**Framework:** Vue-i18n 9.x (legacy mode)

## Unit Testing Guidelines

**Test File Location:** Place test files next to their target modules with `*.test.ts` naming (e.g., `file-manager.test.ts` for `file-manager.ts`)

**Service Testing Architecture:**

- Services are **singletons** with **RPC-based cross-process synchronization** using dependency injection
- Use `createSetupFunction()` to mock service dependencies and state
- Must mock `services/core/stateful-service` and `services/core/injector` before importing services
- Access service instances via `require('./service-name').ServiceName.instance` after setup

**Fake Timers:** Always use `@sinonjs/fake-timers` for time-related testing, not Jest's built-in timers

**Common Test Patterns:**

```typescript
// Service test setup
import { createSetupFunction } from "util/test-setup";

const setup = createSetupFunction({
  state: { ServiceName: { someState: "value" } },
  injectee: { DependencyService: mockDependency },
});

beforeEach(() => {
  jest.mock("services/core/stateful-service");
  jest.mock("services/core/injector");
  jest.resetModules();
});

test("service behavior", () => {
  setup();
  const { ServiceName } = require("./service-name");
  const instance = ServiceName.instance;
  // test implementation
});
```

**RxJS & State Management:** Services use RxJS Subjects/BehaviorSubjects for reactive state, test these observables appropriately

## Code Style

**Formatting:** ESLintのローカル設定がsingle quotes / trailing commas / 2-space indentなどを強制。CSS/LessはStylelint
**Linting:** ESLint with TypeScript + Vue plugins, Stylelint for CSS/Less
**Pre-commit:** Husky + lint-staged runs formatting and linting automatically

## Git & GitHub Workflow

**Repository:** Always push to and create PRs against `github.com/n-air-app/n-air-app` (NOT the original Streamlabs fork)
**Target Branch:** Create PRs against `n-air_development` branch (the main development branch)
**Commits:** Standard commit message format, include context about changes

**Push Remote Configuration:** Developers may use different remotes (personal forks vs main repo):

- Configure via `.claude/settings.local.json` env variables:
  - `NAIR_GIT_PUSH_REMOTE`: remote name (e.g., "origin", or a personal fork remote)
  - `NAIR_GIT_TARGET_REPO`: target repository (e.g., "n-air-app/n-air-app", or a personal fork)
- Use `git push -u ${NAIR_GIT_PUSH_REMOTE:-origin} branch-name` for pushes
- Use `gh pr create --repo ${NAIR_GIT_TARGET_REPO:-n-air-app/n-air-app}` for PRs

**PR Title Rules:** PR titles are collected for patch notes shown to users:

- **User-visible changes:** Use prefixes that will be grouped in patch notes. The title is shown **as-is to end users** in the patch notes, so write it from the user's perspective — what they can now do, what changed, or what was fixed — not as a technical description:
  - `追加:` - New features users can see/use
  - `変更:` - Changes to existing user-visible functionality
  - `修正:` - Bug fixes users would notice
- **Internal/development changes:** Use `開発:` prefix (not shown to users) for technical/internal changes
- Write titles in Japanese using verb form (not noun form): `○○機能を追加`, `○○問題を修正`
- Examples: `追加: ニコニコ生放送のコメント読み上げ機能を追加`, `修正: 配信開始時のクラッシュ問題を修正`, `開発: ユニットテストを追加`

**PR Body Rules:**

- **Issue references:** Use `Closes #NNN` / `Fixes #NNN` / `Resolves #NNN` only when the PR fully resolves the issue — GitHub automatically closes it on merge. For ongoing tracking issues (e.g., security alert trackers), use `関連: #NNN` instead.
- **Dependabot alert numbers:** Write as `Alert NNN` (not `#NNN`, which becomes a PR/issue link). In tables, use the full URL: `[Alert NNN](https://github.com/n-air-app/n-air-app/security/dependabot/NNN)`. Always add the `dependencies` label (`--label "dependencies"`) on dependency update PRs. For multiple CVEs, write each in full (e.g., `CVE-2026-41672/CVE-2026-41674`), not abbreviated (`CVE-2026-41672/41674`).
- **Test plan:** List only items requiring manual verification by a human. Do not list CI checks (`pnpm test`, tsc, CI pass) — branch protection enforces these automatically. Omit the Test plan section entirely for lockfile-only PRs.
- **`gh` body with markdown:** Always pass PR/issue body via `--body-file` (write to a temp file first). Backticks and other shell special characters in `--body "..."` are expanded by the shell.

## Dependencies Notes

**Native Modules:** Official bridge products are prepared separately from pnpm dependencies.
App-owned `nair_windows.node` is the mandatory key/color implementation, independent of libobs.
Do not use `color-picker` / `node-libuiohook` as a fallback or reinstall them for startup;
the replacement policy removes those dependencies. WPF/JS replaces font-manager/node-fontinfo.
OSN/crash-handler dependencies and legacy additional processing are removed; neither is a supported runtime path.
**Package Manager:** Must use pnpm (managed via Corepack), lockfiles committed (pnpm-lock.yaml at root and bin/)
**Node Version:** Build tooling accepts Node.js 24 (>=24.14.0) or 26. Node.js 24.22.1 remains the default pinned in `.node-version` and used by CI (`actions/setup-node`'s `node-version-file`). Bridge setup downloads the fixed Node.js 24.22.1 SDK independently of the executing Node version; Electron's bundled runtime and `@types/node` remain on Node.js 24. Node.js 26 validation does not replace full build/package acceptance on the default version.
**`@types/node` version:** Intentionally pinned to the Node.js 24 major (see `.github/dependabot.yml` ignore rule), independent of the tooling Node version above. `app/` code runs inside Electron's bundled Node.js runtime, not the tooling Node — Electron 44.11.5 bundles Node.js 24.22.3, so `@types/node` must track that major to avoid type-checking against Node APIs that don't actually exist in the running Electron process. Bump this only alongside an Electron major upgrade that changes the bundled Node version.
**Manually-managed dependencies:** `electron`, `electron-chromedriver`, `electron-builder`, `electron-updater`, `@sentry/electron`, and `@sentry/vue` are excluded from Dependabot (see `.github/dependabot.yml` ignore rule) and must be updated manually, each for a different reason:

- `electron`: verify the bridge Node-API addon, separate backend, main/child RPC and remaining native addons against the actual bundled runtime. Historical OSN binary-load checks are not acceptance of the official-only migration. Manually verify startup, sources, recording/streaming, shutdown, and packaged output before releasing an Electron upgrade.
- `electron-chromedriver`: the ChromeDriver build for E2E tests, which must always match the `electron` version exactly — bumped together with it.
- `electron-builder` / `electron-updater`: a past update once broke the packaged app so it could no longer run after installation, so these are now bumped only with careful manual verification of the packaged output.
- `@sentry/electron` / `@sentry/vue`: `@sentry/electron`'s version pairs 1:1 with an internal SDK version shared by the browser-side SDKs (`@sentry/vue`, etc.), but the version numbers themselves don't match (e.g. electron 7.x ↔ vue 10.x), so updating them independently risks a runtime mismatch that Dependabot can't account for. `@sentry/webpack-plugin` is unaffected — it's a build-time sourcemap-upload tool with no version pairing constraint, so it updates normally via the regular minor/patch group.
**Electron 29 ↔ 44 Cookie compatibility (experimental):** Before Chromium opens the Cookie DB, `main-process/cookie-migration.js` prepares schema version 24 with `last_compatible_version=21`, `source_type DEFAULT 0`, and `has_cross_site_ancestor DEFAULT 1`. The ancestor default must be 1 even for unpartitioned cookies; 0 prevents Electron 44 from updating/deleting cookies inserted by Electron 29. Fresh/empty DBs also receive this schema. Existing v24 DBs are rebuilt transactionally, preserving rows and normalizing the unpartitioned ancestor value to 1; unknown columns/indexes/triggers abort the rebuild. A consistent `Cookies.electron44-backup` is made before rebuilding and removed after success. For v21, a consistent `Cookies.electron29-backup` is created and supported cookies are imported through Electron's Cookie API into the compatible DB; expired cookies are omitted. The old backup is deleted only after registration, flush, and attribute verification succeed. Encrypted/partitioned cookies are not covered by the downgrade compatibility guarantee; unsupported migration data/failures retain the old backup and prevent automatic retries. Preparation failures stop startup. `--clearCookies` resets DB files and both backups before Chromium starts, recreating the compatible schema; do not delete a live Cookie DB. Backups contain credentials: never share them, and delete retained backups after re-login when no longer needed. Cookie storage stays alongside the existing browser storage; localStorage is not moved. Validate actual Electron 29/44 round trips with `node scripts/test-cookie-compatibility.js <Electron-29.exe>` using Node 24; this uses temporary profiles and synthetic cookies, including the dev-hosts partition.

**Important:** `.npmrc` is configured with `node-linker=hoisted` to maintain flat node_modules structure for native modules that use relative path references in electron-builder packaging

**bin/ lockfile update:** `bin/` is an independent pnpm project (not part of the root workspace). The root `.npmrc` and `pnpm-workspace.yaml` interfere with `cd bin && pnpm install`, causing it to run in the root workspace context instead. To correctly update `bin/pnpm-lock.yaml`, use the `--ignore-workspace` flag from within the `bin/` directory:

```bash
cd bin && PNPM_HOME="" pnpm install --ignore-workspace
# or for updating specific packages:
cd bin && PNPM_HOME="" pnpm update <package-name> --ignore-workspace
```

Also ensure `bin/package.json`'s `packageManager` field matches the root `package.json` to use the same pnpm version.

Because `--ignore-workspace` skips the root `.npmrc`, `bin/.npmrc` duplicates the `minimum-release-age` setting (7-day release cooldown). Keep the two in sync when changing it.

**bin/ tests:** The release scripts only run on release day, so CI covers their dependencies (S3, GitHub API, prompts, YAML) without network access:

- `pnpm run typecheck:bin` type-checks `bin/` files marked with `// @ts-check` (uses the root TypeScript) to catch API changes in dependencies.
- `bin/release/integration-tests/` runs the real dependencies against a local fake S3 server, a stubbed Octokit `fetch`, and piped stdin. They use `node:test` instead of Jest because `@octokit/rest` and `@inquirer/prompts` are ESM-only.

## Decorators

**Current Status:** See [docs/decorators.md](docs/decorators.md) for decorator usage inventory (Vue 3 migration complete)
