# The Claude driver

This document covers the Claude driver, `back-end/src/agent/claude.ts`: how it runs Claude through the Agent SDK, what it lets Claude use, and the facts about the SDK and the Claude CLI that each of its choices rests on. The driver interface and the session lifecycle are in [architecture.md](architecture.md#sessions), and the words used here are defined in its [Terms](architecture.md#terms).

The driver uses `@anthropic-ai/claude-agent-sdk`, which bundles the Claude CLI as `claude.exe` in `@anthropic-ai/claude-agent-sdk-<platform>-<arch>`. `back-end/package.json` pins the SDK to an exact version, 0.3.332, which bundles CLI 2.1.332, because the CLI's permission behaviour has changed between versions. A statement below that was measured on an older version names that version.

## How a turn runs

- `query({ prompt, options })` starts the CLI and returns an async iterable of messages. `options.cwd` sets the workspace.
- `options.resume` reopens a session by its id. The SDK also has `options.continue`, which reopens the most recent session, and `options.forkSession`, which branches one; the driver uses neither.
- The session id is on the first message, `type: 'system', subtype: 'init'`, and on the final `result` message.
- The `result` message carries `subtype` (`success`, `error_max_turns`, `error_max_budget_usd`, or `error_during_execution`), `usage`, `total_cost_usd`, and `num_turns`.
- `options.mcpServers` takes the `cdk` tools as `createSdkMcpServer({ name, tools: [tool(name, description, inputShape, handler)] })`, where `inputShape` holds the zod schemas of the input's fields. The server runs inside the back end's process. The agent sees each tool as `mcp__<server>__<tool>`, and each must be listed in `options.allowedTools`.
- With `includePartialMessages: true` the stream also carries `stream_event` messages, the Messages API's raw streaming events, text deltas included (see [Progress](#progress)).

Every turn starts its own `query()` that resumes the session by id, so each turn can carry its own model, effort, and limits, and the driver keeps no process between turns. Closing a session therefore has nothing to release.

The SDK can also keep one query open across several messages, by passing an async iterable of user messages as the prompt. Such a query sends one `result` per message, with the same session id each time, and sends `system`/`init` again before each later message. A driver that used it would have to mark turn boundaries by `result`, not by `init`.

## What the agent can use

The session request carries the skills and the `cdk` tools for the project. The driver loads only those, and fails a turn whose session loaded anything else.

| | Allowed | Not loaded |
|---|---|---|
| Tools | File tools, reading inside the workspace and writing inside its `out/`; the `cdk` tools | The shell, web browsing and search, subagents, task lists, notebooks, scheduling, worktrees, and every other built-in tool |
| Skills | The kit's skills for the project: `d2l-scorm-package`, `d2l-content-topic`, `d2l-tenant-qa`, and `d2l-tilt-udl-suggestions`, plus `d2l-experience-router` while the project has no avenue (`skillsFor` in `back-end/src/kit.ts`) | The CLI's own skills, the instructor's personal skills, and skills synced from their Claude account |
| MCP servers | `cdk` | The account's claude.ai connectors, `.mcp.json`, and servers from user settings or plugins |
| Plugins | Only the CLI's built-in plugins that it keeps on and that only refuse tool calls | The CLI's other built-in plugins and the instructor's own plugins |
| Context | The project instructions | Account details such as name and email, and Claude's auto memory |
| Environment | The OS and network variables Claude needs to run, and its own sign-in | Every other variable in the back end's environment, such as API keys, tokens, and other secrets |

### How the driver holds Claude to it

| | Allowed | How |
|---|---|---|
| Built-in tools | `Read`, `Write`, `Edit`, `Glob`, `Grep`, `Skill` | `options.tools` is `BUILT_IN_TOOLS`. It sets the whole built-in tool set, so `Bash`, `PowerShell`, `Task` (subagents), `WebFetch`, `WebSearch`, `ToolSearch`, `NotebookEdit`, and the rest are absent rather than denied. |
| File access | Reads and searches of paths whose real path is inside the workspace; edits of paths whose real path is inside its `out/` | `.claude/settings.json` allows reads and searches under the workspace and `Edit` and `Write` under `out/` (`MUTATING_TOOL_RULES`), and sets `blockReadsOutsideWorkingDirectories`. The pre-tool hook `confineToWorkspace` backs the rules up (see [Path confinement](#path-confinement)). |
| `cdk` tools | `mcp__cdk__<name>` for each tool in the request | `options.mcpServers` holds the request's tools as an in-process server, and `options.allowedTools` names each one, so `dontAsk` runs them without asking. |
| Skills | The request's `skills` | The driver copies only those directories into `.claude/skills/` and passes them as `options.skills`. `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS=1` removes the CLI's bundled skills, such as `code-review`, `debug`, and `verify`. `settingSources: ['project']` keeps `~/.claude/skills/` out, synced account skills included. |
| MCP servers | `cdk` | `strictMcpConfig: true` ignores `.mcp.json`, user settings, plugin servers, and the account's claude.ai connectors. The connectors are what would put the signed-in account's email into the agent's context. |
| Subagents | None | `Task` is not in `options.tools`, and `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS=1` removes the built-in subagent types. |
| Plugins | `cc-plugin-privacy`, `cc-plugin-sec-default` | `settingSources: ['project']` keeps the instructor's plugins out. The CLI's built-in plugins each load, on by default, whenever a server-side feature flag for the signed-in account makes them available, so they can come and go between launches. The workspace settings turn off each one in `BUILT_IN_PLUGINS`, named `cc-plugin-<name>@builtin` on this CLI. The two in `ALWAYS_ON_PLUGINS` are registered with `enabledFromTrustedSettingsOnly`, so project settings cannot turn them off, and the session check allows them. `cc-plugin-privacy` refuses a call that sends the account's email address, and `cc-plugin-sec-default` guards the CLI's own settings and hooks. Neither adds a tool or a skill. In a live turn, `init` listed these two and no other plugin. |
| Auto memory | None | `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. Its directory is under the configuration directory, outside the workspace. |
| Environment | `INHERITED_ENV` in `claude.ts`: `PATH`, home and temp directories, user and locale, the Windows system variables, proxy settings, `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, and `CLAUDE_CONFIG_DIR` for sign-in | `options.env` is `agentEnv()`, which replaces the process's environment: those variables, plus the driver's own switches above. `claude auth status` and `claude auth login` run with the same environment. |

### The session check

The `system`/`init` message, sent at the start of every turn, lists what the session loaded: `tools`, `skills`, `mcp_servers`, `agents`, and `plugins`. `enforceCapabilities` compares it with `allowedCapabilities(req)` before any other message reaches the runner.

- Tools must match exactly, and every allowed skill must load.
- Any MCP server other than `cdk`, any subagent, and any plugin outside `ALWAYS_ON_PLUGINS` is a difference.
- An extra skill is not a difference. `init`'s `skills` lists every skill the CLI discovered, whether or not `options.skills` names it, along with built-in commands that survive `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS`, such as `doctor`, and ones that depend on the signed-in account, such as `design`. The CLI hides built-in commands from the model and refuses any skill outside `options.skills`. This is also why the driver copies only the allowed skills and turns off the bundled ones, instead of relying on `options.skills` alone.

On a difference the driver aborts the query and fails the turn with `agent_unrestricted`, whose message names each difference, for example `unexpected tools: WebFetch; missing skills: d2l-tenant-qa`. The runner logs that message and shows the instructor a plain one. The recorded fixture's first message is a session recorded without these settings, and the integration test checks that the comparison names its extras.

## Permissions

The driver runs Claude with `permissionMode: 'dontAsk'`, which denies anything not pre-approved without prompting. (`acceptEdits`, which the driver doesn't use, approves edits and common filesystem commands inside the workspace.)

Rules live in the workspace's `.claude/settings.json` under `permissions.allow`, `deny`, and `ask`, written as `Read(pattern)`, `Edit(pattern)`, `Write(pattern)`, or `Bash(prefix *)`. In a pattern, `//` starts an absolute path, `/` is relative to the workspace, and `~/` is the home directory. `settingSources: ['project']` loads that file and the workspace's `.claude/skills/`. `permissions.additionalDirectories` widens file access without loading configuration from those directories; the driver doesn't use it.

Under `dontAsk`:

- `Read` is approved straight from an `allow` rule in `.claude/settings.json`, such as `Read(/**)`, with nothing in `options.allowedTools`.
- `Edit` and `Write` are not. A call is denied, even with a matching `allow` rule, unless the same scoped pattern is also in `options.allowedTools`. So the driver puts `MUTATING_TOOL_RULES` in both places.
- A bare tool name in `options.allowedTools`, such as `'Read'` instead of `'Read(/**)'`, approves that tool everywhere and overrides the path-scoped rules in `settings.json`, deny rules included. In a test, `allowedTools: ['Read']` read a file that a deny rule named. So the driver never puts an unscoped built-in tool name in `allowedTools`.
- Every denial arrives as `{ type: 'system', subtype: 'permission_denied', tool_name, decision_reason_type: 'mode', message }`, in one round trip with no prompt. This was seen for `Read`, `Edit`, `Write`, `Bash`, and `PowerShell`.

## Why the agent has no shell

`options.tools` lists neither `Bash` nor `PowerShell`, and no rule names them. Leaving the tools out is the only reliable way to keep commands from running:

- Both tools approve commands they recognize as read-only on their own, in `dontAsk` too, with no rule anywhere. On SDK 0.3.274, `git status` ran with no `Bash` rule in `settings.json` or `options.allowedTools`. The CLI 2.1.274 source shows this is by design.
- `Read(/**)` and `Edit(/**)` bind the file tools, not shell commands, so a command could read and write anything the instructor can, the agent's own sign-in included.
- Narrower rules are no boundary. `Bash(node *)` matches the literal command text, and `node -e` runs anything.

## Path confinement

`options.hooks.PreToolUse` and `PostToolUse` are in-process callbacks. A pre-tool hook denies a call by returning `hookSpecificOutput.permissionDecision: 'deny'` with a `permissionDecisionReason`.

The driver's hook, `confineToWorkspace`, is layer 3 of the confinement in [architecture.md](architecture.md#workspaces). It resolves every path a file tool names, Glob's pattern included, the way the CLI does: it trims whitespace and expands a leading `~`, then takes the real path. It denies anything outside the workspace, and any `Edit` or `Write` outside `out/`, so `..`, the home directory, and links cannot leave.

**The OS sandbox.** `sandbox.enabled` in settings confines shell writes to the workspace and blocks network access except `sandbox.network.allowedDomains`, and `sandbox.failIfUnavailable` makes an unsupported computer refuse to run. It works on macOS, Linux, and WSL2, not on native Windows, so on an instructor's computer CDK relies on layers 1 to 3. The agent has no shell for the sandbox to confine.

## Attachments

The driver lists a turn's attachments by path after the instructor's text, because `query()` takes one string, and the agent opens each with `Read`:

- `Read` returns a PNG or JPG as an image, text as text, and a PDF whole, as a document the model reads page by page, figures included.
- A Word file can't be read this way, which is why the back end gives the agent its text instead.

A PDF has two limits:

- `Read` asks poppler's `pdfinfo` for the page count, and refuses a PDF of more than 10 pages unless the call names `pages`. Reading by `pages` renders the pages with poppler's `pdftoppm`, 20 at a time.
- When `pdfinfo` is not installed, as on most Windows computers, the page count is unknown and `Read` sends the whole PDF. The request then depends on the model API's documented limits for a PDF, about 100 pages and 32 MB per request after base64 has grown the file by a third. Those limits were not measured here.

So on a computer without poppler a PDF of up to about 100 pages is read whole, and a longer one fails to load.

The live test of attachments, on Windows without poppler, gave the agent a one-page PDF and a Word file's text. The agent called `Read` once on each path, the PDF coming back as "PDF file read", and answered from both. A follow-up in the session, reopened by its id with no attachments, answered from the PDF without reading it again. `files/` was unchanged byte for byte.

## Progress

The driver reports the main agent's steps as `status` events, and sends each tool call's `tool_start` as soon as its summary is known. Nothing is sent on a timer; each event answers a message from the stream. It relies on these messages:

- `system`/`status` with `status: 'requesting'` arrives before each model request, ahead of `rate_limit_event` and the first `stream_event`, so it is the earliest sign of a new request: "Thinking…".
- `stream_event` `content_block_start` with a `thinking` or `redacted_thinking` block marks thinking inside a response: "Thinking…" again, which the runner drops as a repeat when nothing came between. Thinking deltas carry no text, because the display is redacted.
- `system`/`api_retry` reports a failure that will be retried after a delay: "The agent's service is busy. Trying again…".
- `system`/`status` with `status: 'compacting'` marks the start of condensing: "Condensing the conversation…". `compact_boundary` arrives only once condensing is done and is not used; the next `requesting` moves the feed on.
- `stream_event` `content_block_start` with a `tool_use` block carries the call's `id` and `name`. The `input_json_delta` events that follow carry its input as JSON fragments, keyed by the block's `index`. The completed `assistant` message arrives only after every fragment, which for a large file can be minutes later.
- `parent_tool_use_id` on `stream_event`, `assistant`, and `user` messages is non-null inside a subagent. Those messages produce no events, so the main agent's call to the subagent is its one line. `status`, `api_retry`, and `compact_boundary` carry no `parent_tool_use_id`, so the driver treats them as the main agent's. The SDK's types don't confirm that; they do show that a subagent's retries have their own field, `subagent_retry` on `tool_progress`.

**Tool lines.** The driver collects each streaming call's fragments and parses them with `partial-json`, which leaves out a string until its closing quote arrives, so a summary built from the parsed fields never changes. It sends `tool_start`:

- at the block's start, when the summary needs no input: Glob, Grep, a `cdk` tool, or "Using <name>"
- once the `file_path` the summary is built from is complete
- otherwise, from the completed `assistant` message

It parses a call's fragments only until its line is out. Write's schema puts `file_path` before `content`, so a large file's content is never parsed again. A set of started call ids keeps it to one `tool_start` per call.

**Summaries.** Each `tool_start` carries a plain-language `summary` built from the tool's name and input: "Reading", "Writing", or "Editing" plus the file's name, "Searching the files" for Glob and Grep, the tool's own `summary` for a `cdk` tool, such as "Checking the activity", and "Using <name>" for any other tool. A file tool without a `file_path` names "a file", as in "Editing a file".

**Failures.** A result the provider marked as an error (`subtype: 'success'` with `is_error: true`, such as a rate limit or an expired sign-in) is a failed turn, not a completed one. The driver codes it from the `error` on the turn's assistant messages:

| Claude's `error` | Turn error |
|---|---|
| `authentication_failed`, `oauth_org_not_allowed`, `verification_required` | `agent_signed_out` |
| `billing_error`, `account_on_hold` | `agent_billing` |
| `rate_limit`, `overloaded` | `agent_busy` |
| anything else | `agent_error` |

## Stopping a turn

The driver calls `query().interrupt()`, what Claude Code's Esc key does, when the turn's signal fires. The CLI records `[Request interrupted by user]` in the transcript, sends a `result` with subtype `error_during_execution`, which the driver reports as `cancelled`, and exits. A resumed session keeps its id and history.

The driver aborts instead, through `options.abortController`, only if the interrupt fails, the turn hasn't ended within `INTERRUPT_GRACE_MS` (3 seconds), or the signal fired before the query started. An abort is slow: the SDK closes the CLI's standard input and kills it only if it is still running 5 seconds later. On SDK 0.3.274, a turn streaming a long `Write` ended about 7 seconds after an abort, and about 0.6 seconds after an interrupt.

After an abort, consuming the query throws a plain `Error` with the message `'Operation aborted'`, not a `DOMException` or `AbortError`, and with no `code`. A few in-flight events, such as `stream_event` deltas, `rate_limit_event`, and `system`/`thinking_tokens`, can still arrive before it; none was a new `tool_use`. A turn aborted just after it started writing a long file left no partial file. The driver treats that error, or `signal.aborted`, as `cancelled`, not `failed`.

## Limits

`maxTurns` and `maxBudgetUsd` are enforced by the SDK, which leaves out the matching CLI flag when either is undefined, so an omitted `TurnLimits` field imposes no limit. The back end's `AGENT_MAX_STEPS` and `AGENT_MAX_BUDGET_USD` settings set both on every turn. The SDK has no wall-clock limit; a caller that wants one fires the turn's abort signal.

Measured with a subscription sign-in:

- `maxTurns: 1` stopped a build request with `error_max_turns` after 8 seconds, and the result reported `num_turns: 2`: the model call that reaches the limit counts.
- `maxBudgetUsd: 0.01` stopped a one-word reply with `error_max_budget_usd` after one step that reported `total_cost_usd` 0.09.
- The CLI computes `total_cost_usd` at API prices whether the account is billed by API key or by subscription, and the budget applies to that figure.

## Model and effort

Each turn is sent with the instructor's settings, which become `options.model` and `options.effort` on that turn's `query()`. Because every turn starts its own query, a resumed session runs each turn on the model it is sent with and needs no reopening. A null effort leaves `options.effort` out, so the CLI uses its default effort; otherwise the SDK passes it as `--effort`. The default model is `DEFAULT_MODEL` in `claude.ts`, `claude-sonnet-5-5`.

In a live run, a turn on `claude-sonnet-5-5`, then the same session resumed on `haiku` with effort `low`, replied from `claude-sonnet-5-5` and then `claude-haiku-5-5`, as each `init` named. `init` doesn't report the effort. `modelUsage` is no record of a turn's model: a resumed session's result includes its earlier turns, and the CLI makes small side calls on Haiku. The model in the `assistant` messages shows which model replied.

## The model list

`models()` starts the packaged Claude Code with `query()`, the agent's environment, no setting sources, no tools, and a prompt that never sends a message. It calls `supportedModels()` and closes the query.

- No request reaches Claude. With `ANTHROPIC_BASE_URL` pointed at a local logger, the only request was a `HEAD /api/hello` connectivity check, and no `assistant` or `result` message arrived.
- Each row is an alias such as `sonnet` with its `resolvedModel`, here `claude-sonnet-5-5`, so the default model matches the `sonnet` row.
- Claude Code returns its built-in list even while signed out and with no network, so the driver first checks `auth status` and reports no models while signed out.
- Signed out, the driver answered in about 0.4 to 0.6 seconds; the first list with an API key took about 2 seconds.
- The driver keeps the list for the rest of the process, since it changes only with the account, and lists again after a sign-in from the app ends. A list that fails or takes over 15 seconds is logged and reported as empty.

## Sign-in

- `claude auth status` prints JSON with `loggedIn` in about 0.3 seconds, from the stored login, with no request to Claude, and exits with 1 when signed out.
- An API key in the environment counts as signed in.
- An expired login still reports `loggedIn: true`, so the turn that follows fails with `agent_signed_out`.
- `claude auth login --claudeai` without a terminal opens the default browser through `rundll32 url,OpenURL`, at an authorize URL that redirects to `http://localhost:<port>/callback`. It stores the login in the configuration directory when the browser returns, and exits. If no browser opens, it waits for a pasted code, which the app cannot supply.

## Saved sessions

Claude keeps transcripts, settings, and sign-in under its configuration directory, `~/.claude`. `CLAUDE_CONFIG_DIR` moves all three together. Transcripts are stored per workspace, as `~/.claude/projects/<workspace>/<id>.jsonl`, and pruned after `cleanupPeriodDays`.

Deleting a project deletes its sessions:

- `listSessions({ dir, includeWorktrees: false })` lists the sessions saved for the workspace, and `deleteSession(id, { dir })` deletes each one's `.jsonl` transcript and its subfolder.
- The SDK reads `CLAUDE_CONFIG_DIR` from the back end's own environment, the same value the driver gives the agent, so both look in one folder.
- The driver deletes every session listed, not only the project's current `sessionId`, because a session that could not be reopened leaves an earlier one behind.
- It leaves `projects/<workspace>/` empty, since the SDK has no call that removes it. It writes no project entry to `.claude.json` and leaves no file history. A live run against a throwaway configuration directory, with two sessions in one workspace, deleted both transcripts for $0.0046.
- If `deleteSession` deletes a transcript and then fails on its subfolder, the session is no longer listed, so the subfolder stays.

## Startup time

Measured on one Windows computer, from calling `query()` to the first text delta:

- **Cold**, the first `query()` in a new Node process: about 9 to 11 seconds.
- **Warm**, a later `query()` in the same process, resuming the session: about 1.5 to 2 seconds.

The back end is a long-lived process, so after its first turn every turn starts warm.

## Sources

[Agent SDK TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript), [sessions](https://code.claude.com/docs/en/agent-sdk/sessions), [custom tools](https://code.claude.com/docs/en/agent-sdk/custom-tools), [permissions](https://code.claude.com/docs/en/agent-sdk/permissions), [streaming input vs single message](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode), [hooks](https://code.claude.com/docs/en/hooks), [sandboxing](https://code.claude.com/docs/en/sandboxing), [settings reference](https://code.claude.com/docs/en/settings-reference), [permission rules](https://code.claude.com/docs/en/permissions), [permission modes](https://code.claude.com/docs/en/permission-modes), [Windows installation notes](https://code.claude.com/docs/en/troubleshoot-install), [devcontainer](https://code.claude.com/docs/en/devcontainer). Beyond the documentation, facts here come from the SDK's types, the bundled CLI's source, the recorded fixture in `back-end/src/agent/__fixtures__/`, and the live tests in `claude.live.test.ts`.
