# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

N Air is an Electron-based desktop streaming application for niconico live streaming, forked from Streamlabs OBS. It combines Vue.js frontend with native OBS streaming capabilities, specifically tailored for Japanese live streaming needs.

**Tech Stack:** Electron 44.5.1, Vue.js 3.5.34, TypeScript 5.5.4, OBS Studio Node, Webpack 5

## Development Commands

**Setup:**

```bash
# Install dependencies (requires GitHub Personal Access Token for @n-air-app packages)
npm login --scope=@n-air-app --registry=https://npm.pkg.github.com
pnpm install
pnpm install --dir bin  # Required for pnpm start
```

**Worktrees:** Each git worktree is an independent directory and does not share `node_modules` with the main working tree. Always run `pnpm install` (and `pnpm install --dir bin`) immediately after creating a worktree before building or running the app. When using Claude Code, call `EnterWorktree({ path })` to switch the session's cwd into the worktree (avoids needing `Set-Location` on every subsequent command).

**Development:**

```bash
pnpm run compile    # Build development assets
pnpm start          # Run application
pnpm dev            # Development mode with hot reload (webpack dev server + electron)
pnpm run watch      # Watch mode compilation
pnpm run native:setup # Prepare/select official prebuilt OBS 30.2.3 (experimental; Windows x64; no OBS build)
pnpm run native:compile # Build native bridge, then compile app assets
pnpm run native:start # Opt-in bridge using the CMake-selected runtime
pnpm run native:test # Run CTest against the built native bridge (no build/download)
```

**OBS bridge:** Run `native:setup` → `native:compile` → `native:start`.
Setup acquires/reuses verified inputs and generates local presets, without building.
Setup selects a preset and binary directory in `.local/obs-bridge-selection.json` only after succeeding.
The only bridge supplier is official prebuilt OBS 30.2.3, using `obs-bridge-official`,
`.local/obs-official-30.2.3-inputs`, and `native/obs-bridge/build-official-30.2.3-ninja`.
The Streamlabs portable/mux and source-built upstream bridge configurations are removed.
A failed setup leaves the previous selection unchanged. Normal `pnpm start`, `pnpm test`,
and package builds without an explicit bridge opt-in retain legacy OSN.
Compile configures/builds the selected preset, refreshes `.local/obs-bridge-stage/resources/obs-bridge`
using the same verified deployment as electron-builder, and runs `pnpm run compile`.
Start verifies and reuses the existing stage, never loading from the build directory.
Initial startup, a stage without a receipt, or a different selected build directory creates a fresh stage.
Native build changes in the same directory are applied by `native:compile` or `native:start -RefreshStage`.
`-BuildDirectory` must match the official setup selection; `-CheckOnly` verifies without launching or creating a profile.
A lease prevents stage replacement during `native:start`; failed staging/verification never falls back.
After an abnormal launcher exit, inspect the lease PID before manually removing a stale lease/pending directory.
Compile/start/test require a valid official selection; there is no missing-selection or old-supplier fallback.
Missing selections and obsolete `current`/`streamlabs`/`upstream` selections require successful `native:setup` first.
Bridge E2E and packaging also use the official runtime only; an explicit packaging build path does not restore old suppliers.
An explicit packaging/E2E build path can be verified independently of the selection file;
compile/start/test still require the official setup selection and matching paths/presets.
Official parity and full runtime acceptance remain incomplete; `licenseReview.releaseReady: false` is mandatory.
Changed hashed recipes/verifiers can invalidate existing provenance. Preserve inputs/build trees before fresh setup;
never rewrite ownership receipts or repair runtime bytes to bypass verification.
After the 2026-11-09 VST editor restriction removal, backend build and 158 unit tests passed,
but CTest rerun stopped before execution at configure with `derived source owner mismatch`.
Real editor behavior/new packaging remain unverified; `dist` still contains the pre-removal package.
Start uses verified staged build products (no build/download), launches the app, and uses normal N Air saved data by default (including writes).
To isolate data, pass `-ProfilePath path`; the actual userData directory is `path/nair-client`.
An inherited `NAIR_CACHE_DIR` is ignored unless `-ProfilePath` is specified.
Pass `-WindowsNative` to explicitly try the separate `nair_windows.node` hotkey addon
and its desktop-wide screen color picker; existing key/color native packages remain the default.
Font enumeration and file metadata use Windows WPF and JS in all startup modes,
without font-manager/node-fontinfo native binaries. Windows PowerShell/WPF is required
for the installed font selector.
Bridge startup replaces the old crash-handler with main-process renderer monitoring
and local-only backend minidumps under userData/CrashDumps/obs-backend.
Legacy OSN startup retains the old handler. Backend dumps may contain credentials:
never upload/share them and delete them after investigation. Forced termination does not generate a dump.
After compiling, `native:test` runs all CTest tests serially
with failure output and fails if no tests are found, without downloading or building.
Use `-TestRegex '^transport$'` to select tests; `-PresetName` must match the official setup selection.
For individual rebuilds/tests, VS Code CMake Tools is also available.
`compile` builds only Webpack assets.
The official bridge build requires the separately installed
MSVC v143 14.44 (VS 2022 17.14) toolset; setup refuses unverified newer toolsets.
Setup-generated inputs and local presets are not committed. See [docs/obs-bridge-packaging.md](docs/obs-bridge-packaging.md).

**Build & Package:**

```bash
pnpm run compile:production     # Production build
pnpm run package                # Package for distribution (stable)
pnpm run package:public-unstable  # Package unstable build
pnpm run install:dist            # Install + launch whatever installer is already in dist/ unattended (any package:* output)
pnpm run package:local:install   # compile:production + package:local + install:dist chained
```

> **Note:** `install:dist` and `package:local:install` show a UAC elevation prompt once (the NSIS installer requires `perMachine: true`), so they cannot run fully unattended in CI or a background agent session — only run them when a human is present to click through the UAC prompt.

**Testing:**

```bash
pnpm test           # OSN E2E/API suite (i18n check + TypeScript compile + node:test)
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

**OBS Integration:** Native OBS Studio Node bindings for video streaming, source management, scene collections, and filters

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
**Target Branch:** Create PRs against `n-air-development` branch (the main development branch)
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

**Native Modules:** Several native dependencies hosted on GitHub releases (obs-studio-node, font-manager, etc.)
**Package Manager:** Must use pnpm (managed via Corepack), lockfiles committed (pnpm-lock.yaml at root and bin/)
**Node Version:** Build tooling accepts Node.js 24 (>=24.14.0) or 26. Node.js 24.22.1 remains the default pinned in `.node-version` and used by CI (`actions/setup-node`'s `node-version-file`). Bridge setup downloads the fixed Node.js 24.22.1 SDK independently of the executing Node version; Electron's bundled runtime and `@types/node` remain on Node.js 24. Node.js 26 validation does not replace full build/package acceptance on the default version.
**`@types/node` version:** Intentionally pinned to the Node.js 24 major (see `.github/dependabot.yml` ignore rule), independent of the tooling Node version above. `app/` code runs inside Electron's bundled Node.js runtime, not the tooling Node — Electron 44.5.1 bundles Node.js 24.21.0, so `@types/node` must track that major to avoid type-checking against Node APIs that don't actually exist in the running Electron process. Bump this only alongside an Electron major upgrade that changes the bundled Node version.
**Manually-managed dependencies:** `electron`, `electron-chromedriver`, `electron-builder`, `electron-updater`, `@sentry/electron`, and `@sentry/vue` are excluded from Dependabot (see `.github/dependabot.yml` ignore rule) and must be updated manually, each for a different reason:

- `electron`: obs-studio-node 0.25.56 uses Node-API (NAPI_VERSION=7), so a different Electron major does not necessarily require rebuilding it. Its distributed binary and the other native addons were verified to load under Electron 44.5.1, including OSN IPC and renderer/@electron/remote access. This does not guarantee full OBS/streaming compatibility: manually verify startup, sources, recording/streaming, shutdown, and packaged output before releasing an Electron upgrade.
- `electron-chromedriver`: the ChromeDriver build for E2E tests, which must always match the `electron` version exactly — bumped together with it.
- `electron-builder` / `electron-updater`: a past update once broke the packaged app so it could no longer run after installation, so these are now bumped only with careful manual verification of the packaged output.
- `@sentry/electron` / `@sentry/vue`: `@sentry/electron`'s version pairs 1:1 with an internal SDK version shared by the browser-side SDKs (`@sentry/vue`, etc.), but the version numbers themselves don't match (e.g. electron 7.x ↔ vue 10.x), so updating them independently risks a runtime mismatch that Dependabot can't account for. `@sentry/webpack-plugin` is unaffected — it's a build-time sourcemap-upload tool with no version pairing constraint, so it updates normally via the regular minor/patch group.
  **Electron 29 → 44 Cookie migration:** Before Chromium opens the Cookie DB, `main-process/cookie-migration.js` reads schema version 21 and creates a consistent `Cookies.electron29-backup` alongside it. Plaintext, unpartitioned cookies are imported through Electron's Cookie API; expired cookies are omitted. The backup is deleted only after all supported cookies are registered, flushed, and their values/attributes verified. Encrypted/partitioned cookies or failures retain the backup and prompt for re-login; a retained backup prevents automatic retries from overwriting newer login information. Backup/read failures stop startup to protect the original DB. `--clearCookies` also deletes the backup. Backups contain credentials: never share them, and delete retained backups after re-login when no longer needed. This does not support downgrading a migrated profile to Electron 29.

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
