# @zhidal/dsh-guided-goal

A private dsh (DeepSeek Harness) plugin that registers the `/guided-goal` slash command:
a single structured interview turns a vague request into a **five-section, verifiable
goal contract**, then hands it to dsh's built-in goal subsystem (`ctx.goals.create`).
Automatic continuation, round budgets and status display all stay with `dsh-goal` and
`goal-round-driver`; this plugin does not implement a continuation loop of its own.

## Install (development)

This package is a **TypeScript source entry** (`main: "src/index.ts"`) and only supports
`link:` installs — Node's native type stripping is only available for linked packages;
entity installs (git/npm/tarball) fail with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`.

```sh
dsh plugin --profile test add link:<absolute repo path>/plugins/dsh-guided-goal
```

`cordis.patch.yml` adds one insert row whose id matches the exported `name`
(`dsh-guided-goal`). The entry declares `inject = ['commands']`; `goals` and
`userQuestions` are soft dependencies resolved inside the handler from the context,
and a missing one returns a readable error instead of blocking plugin loading.

## Usage

```text
/guided-goal <one-line objective>
/guided-goal <paste a contract that already has all 5 sections>
```

- **With a one-line objective**: five questions (success criteria / verification / round
  cap / boundaries / stop conditions); the argument becomes `## Objective`.
- **Without arguments**: six questions; the first asks for the objective itself.
- **Pasted contract**: when all five headings are present (`## Objective`,
  `## Success criteria`, `## Verification`, `## Boundaries`, `## Stop conditions`) and
  `Objective` is non-empty, the interview is skipped. `maxGoalRounds=12` or
  "最多 12 轮" in the text sets the budget; otherwise the default is 8.

Questions are asked one at a time and may be cancelled at any time; cancelling creates
no goal. Every question accepts custom text in addition to the offered options; custom
lists may be separated by newlines or semicolons.

### Rendered objective

The command renders five fixed sections (each with at least one `- ` bullet; an empty
section becomes `- (未指定)`) and folds the round budget into the last bullet of
`Stop conditions`:

```markdown
## Objective

- add --json output to foo

## Success criteria

- pnpm test passes

## Verification

- run pnpm test

## Boundaries

- do not touch unrelated files

## Stop conditions

- same blocker for 3 consecutive rounds
- 轮数上限：8 轮（maxGoalRounds=8）；达到上限即停止并回报，不得自行加轮。
```

`goal-round-driver` sends the objective verbatim with every `<goal_round>`, so the round
budget must be self-contained inside the objective.

### Behaviour and failure paths

| Situation                                         | Outcome                                                                                                              |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| A goal is already `active` / `paused` / `blocked` | Error identical to `/goal`, no interview, no goal created; a `complete` goal may be replaced                         |
| `goals` service missing                           | Error: goals service unavailable                                                                                     |
| `userQuestions` missing / no answerer             | Error that suggests pasting a five-section contract (`NO_PROVIDER` likewise)                                         |
| Interview cancelled (`ASK_ABORTED`)               | Error: interview cancelled, no goal created                                                                          |
| `goals.create` throws `GOAL_ALREADY_EXISTS`       | The same "goal already exists" text as `/goal`                                                                       |
| `Success criteria` or `Verification` missing      | Goal is still created; the summary warns that the contract is incomplete and the model may declare completion itself |

On success the command returns a Chinese summary: goal id, round cap, `activation`,
incomplete-field warning, the full objective, and next steps (`goal-round-driver` starts
when the next round is idle; use `/goal` to inspect, pause or clear).

### Boundaries (v1)

- No system-prompt injection and no model-facing submit tool: goals are created only in
  the host-side command handler, i.e. from a command the human typed.
- No goal events, no dsh core changes, no local files.
- The command accepts no attachments (text `rawInput` only).

## Development

```sh
pnpm --filter @zhidal/dsh-guided-goal typecheck
pnpm vitest run plugins/dsh-guided-goal/src
pnpm lint && pnpm typecheck && pnpm test
```

Design decisions and semantics live in [`docs/design.md`](./docs/design.md).

Private package (`private: true`), not published to npm; version bumps still go through
Changesets.
