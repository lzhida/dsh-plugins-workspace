# dsh-plugins-workspace

English | [简体中文](./README.md)

A plugin repository for [dsh](https://www.npmjs.com/package/@deepseek-ai/dsh) (DeepSeek Harness) — a TypeScript + cordis plugin monorepo. It currently hosts 11 packages: 6 public packages [@zhidal/dsh-llm-fallback](./plugins/dsh-llm-fallback/README.md) and [@zhidal/dsh-patent](./plugins/dsh-patent/README.md) (published on npm), [@zhidal/dsh-victauri](./plugins/dsh-victauri/README.md) (build-based distribution, first release), and the kanban trio [@zhidal/dsh-kanban](./plugins/dsh-kanban/README.md) / [@zhidal/dsh-kanban-mode](./plugins/dsh-kanban-mode/README.md) / [@zhidal/dsh-kanban-bundle](./plugins/dsh-kanban-bundle/README.md) (first release), plus 5 internal private packages [@zhidal/dsh-anytype](./plugins/dsh-anytype/README.md) / [@zhidal/dsh-decision](./plugins/dsh-decision/README.md) / [@zhidal/dsh-guided-goal](./plugins/dsh-guided-goal/README.md) / [@zhidal/dsh-open-design](./plugins/dsh-open-design/README.md) / [@zhidal/dsh-vitepress](./plugins/dsh-vitepress/README.md) (private, unpublished). All public packages are build-based distributions whose entry is the esbuild-bundled dist.

> **Project status**: this repository is a personal development/experimentation project, open-sourced for sharing. It is **not guaranteed to be maintained** — issues and PRs may go unanswered — and package APIs or plugin behavior **may change in breaking ways at any time** (including in patch/minor releases), with no backward-compatibility guarantee. Evaluate the risk and pin dependency versions before using in production.

> **Pure AI development**: all code in this repository is written entirely by AI coding agents.

## Plugins

### @zhidal/dsh-llm-fallback

The model-fallback plugin for dsh: it intercepts global LLM calls and, when the session-selected model (the de-facto primary) fails, automatically switches to the next `provider/model` in the fallback queue **without interrupting the conversation**. Supports per-candidate retries (`retriesBeforeSwitch`), cooldown skipping of failed candidates, and a visual settings card; routing decisions use only stable host failure codes. See [plugins/dsh-llm-fallback/README.md](./plugins/dsh-llm-fallback/README.md) for features, internals, configuration, and troubleshooting; the roadmap of future strategy dimensions (time-window restrictions, cost routing, etc.) and its decision checklist live in [docs/llm-fallback-roadmap.md](./docs/llm-fallback-roadmap.md) (Chinese).

### @zhidal/dsh-patent

The "patent disclosure" preset bundle for dsh: an inventor-mode tool row for drafting disclosure documents — claim-set structure validation, disclosure template filling (bundled docx / user-provided template / plain markdown), and format compliance checks, with the methodology skill embedded. See [plugins/dsh-patent/README.md](./plugins/dsh-patent/README.md) (Chinese).

### @zhidal/dsh-victauri

The Tauri development-and-testing environment plugin for dsh: it bridges all **35 debugging/testing tools** exposed by [Victauri](https://github.com/4da-systems/Victauri) (the MCP server embedded in Tauri apps) into native dsh tools, and bridges the `victauri` CLI capabilities (check / test / doctor / coverage, etc.) — **39 dsh tools** in total (including the CLI bridge, CLI probe, tool discovery, and the `victauri_doctor` bridge health check). The primary channel talks REST directly to the Victauri discovery endpoint, the secondary channel spawns the CLI, and connections are established lazily. See [plugins/dsh-victauri/README.md](./plugins/dsh-victauri/README.md) (Chinese) for the tool catalog, configuration, and troubleshooting.

### @zhidal/dsh-kanban

The task-board service for dsh (vendored from upstream cloader/dsh-taskboard v0.10.0): multi-project task cards, claiming/gating (`blockedBy` dependencies), comments, execution reports, and scheduled runs (scheduler ticks every minute), with a built-in kanban web panel (`/dsh-kanban`). It is a build-based distribution with a JS entry and supports entity installs. Known limitations: upstream tests are not shipped with the package, and `engines.dsh >= 0.2.2-rc.3` (following the upstream README recommendation; installing on host 0.2.1-rc.2 is rejected by the compatibility guard). See [plugins/dsh-kanban/README.md](./plugins/dsh-kanban/README.md) (Chinese).

### @zhidal/dsh-kanban-mode

The "kanban mode" agent preset bundle for dsh: registers the `kanban-mode` preset, the `kanban-task-create` skill, and three kanban tools (`kanban_ready_cards` / `kanban_plan_check` / `kanban_schedule_run`), so agent sessions work under kanban discipline. Zero `@deepseek-ai/*` runtime dependencies; programmatic preset registration (mutually exclusive with declarative presets); must be installed alongside dsh-kanban (degrades when the service is missing). See [plugins/dsh-kanban-mode/README.md](./plugins/dsh-kanban-mode/README.md) (Chinese).

### @zhidal/dsh-kanban-bundle

The one-click bundle for the kanban trio (pure manifest, no code): one `plugin add` installs both the dsh-kanban and dsh-kanban-mode plugin rows, each guarded with `!!js` against duplicate same-package-different-id dual-instance double schedulers. Note: row ids must match the component packages (the loader dedupes by id); do not copy insert rows into the profile patch; when the component packages and the bundle are installed together the panel toggle stops working. All three new packages are 0.1.0 first releases, exempt from changesets per the repo's "first-release exception". See [plugins/dsh-kanban-bundle/README.md](./plugins/dsh-kanban-bundle/README.md) (Chinese).

## Installation

Prerequisites: Node ≥ 22, pnpm 11, dsh installed.

```sh
dsh plugin add @zhidal/dsh-llm-fallback                       # npm install (recommended)
dsh plugin add link:<absolute repo path>/plugins/dsh-llm-fallback  # in-repo development (link: must be absolute)

dsh plugin add @zhidal/dsh-victauri                           # npm install (recommended)
dsh plugin add link:<absolute repo path>/plugins/dsh-victauri      # in-repo development (link: must be absolute)

dsh plugin add @zhidal/dsh-patent                             # npm install (recommended)
dsh plugin add link:<absolute repo path>/plugins/dsh-patent        # in-repo development (link: must be absolute)

dsh plugin add link:<absolute repo path>/plugins/dsh-kanban-bundle # kanban trio one-click install (bundle, dev-time link:)
# install the component packages individually:
dsh plugin add link:<absolute repo path>/plugins/dsh-kanban
dsh plugin add link:<absolute repo path>/plugins/dsh-kanban-mode
```

For the full install options (npm / link / git / tarball), `allowBuilds` approval, and install verification, see each package README ([dsh-llm-fallback](./plugins/dsh-llm-fallback/README.md) / [dsh-victauri](./plugins/dsh-victauri/README.md) / [dsh-patent](./plugins/dsh-patent/README.md)).

> **Note when adding a TS-source-entry plugin**: a TS source entry (`main: "src/index.ts"`) only supports a local `link:` install **with an absolute path** — a relative `link:` path is resolved by pnpm against the profile directory and always fails; git/npm/tarball entity installs are rejected by Node with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`. Entity installs require a dist entry (esbuild bundle) like dsh-llm-fallback.

## Development

```sh
pnpm install        # install deps and run lefthook install automatically; also triggers each build-based package's prepare to build dist
pnpm lint           # ESLint (flat config, TS)
pnpm format         # Prettier write (format:check validates only)
pnpm typecheck      # per-package tsc --noEmit
pnpm test           # Vitest across all src/**/*.test.ts
```

- **Build-based distribution**: `@zhidal/dsh-llm-fallback` and `@zhidal/dsh-victauri` (like `@zhidal/dsh-patent`) point their `main` at the esbuild-bundled `dist/index.js` (rebuild one alone with `pnpm --filter @zhidal/dsh-llm-fallback build`) — the only viable entry scheme while the host Node refuses type-stripping for `.ts` files under node_modules;
- **E2E**: no dedicated script — follow the manual CLI flow in [.agents/skills/dsh-plugin-dev/SKILL.md](./.agents/skills/dsh-plugin-dev/SKILL.md) §5: boot a real dsh instance under a dedicated profile (default `test`, auto-bootstrapped from the official web template when missing); the plugin list is isolated per profile while `DSH_HOME` stays the global `~/.dsh` (model credentials are shared); assert the `[dsh-llm-fallback] plugin loaded` log, port reachability, and tokened URL page health; `plugin remove` afterwards;
- **Adding a plugin**: create `plugins/<name>/` modeled on `plugins/dsh-llm-fallback/package.json`; `pnpm-workspace.yaml` picks it up automatically; keep `@deepseek-ai/cordis` in `devDependencies` with `import type` only (the framework is provided by the host at runtime);
- **Versioning & release**: Changesets (`pnpm changeset` → `changeset:version`) plus the `{shortName}-v{X.Y.Z}` git tag that triggers the npm release pipeline — see [.changeset/README.md](./.changeset/README.md) and [scripts/release/README.md](./scripts/release/README.md);
- **Commits**: Chinese Conventional Commits; develop on `feat/*` / `fix/*` branches merged into `dev`, then into `main` after verification.
- **CI**: a GitHub Actions pipeline ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs on push / PR targeting `main` and `dev`, executing the same `format:check → lint → typecheck → test` gate chain as local development on Ubuntu with Node 22 / 24; [tests/ci-workflow.test.ts](tests/ci-workflow.test.ts) is a regression test for the pipeline itself, guarding the scripts it invokes, the gate order, and pinned action versions. E2E and npm publishing are out of CI scope (the former needs a real dsh instance and credentials, the latter publish authorization).

## License

The repository as a whole is licensed under [MIT](./LICENSE); where an individual package directory carries its own `LICENSE` (e.g. `@zhidal/dsh-kanban`, derived from Apache-2.0 upstream), that package's license governs.
