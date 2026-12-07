# back-end

The back end (`src/`): runs turns with the agent, runs the QA gate against `kit/`, creates builds, deploys to D2L, and translates findings into plain language for the front end.

`kit/` is the actual D2L Content Development Kit — the skills, QA/lint gate, and probes carried over from the internship prototype. It's hardened and extended in place as part of this project, not treated as a frozen reference copy. It stays plain CommonJS JavaScript (its own `kit/package.json` sets `"type": "commonjs"`) and is not part of the TypeScript toolchain below.

## Setup

Requires Node ^20.19, ^22.13, or 24+.

Install from the repository root, which installs the back end, the front end, and the shared contract together:

```
npm install
```

Then, in `back-end/`:

```
npm start
```

`npm start` runs the server from source and logs its address and data directory. `npm run dev` does the same and restarts the server when a file under `src/` changes; a restart can end a running turn as `interrupted`, so use `npm start` when running real turns.

The agent needs a Claude sign-in on this machine or `ANTHROPIC_API_KEY` set in the environment or in `.env`. `GET /api/me` reports whether it is signed in, from the packaged Claude Code's `auth status`, and `POST /api/agent/sign-in` starts its sign-in in the browser.

### Settings

Every setting is optional. To change one, copy the example and uncomment its line:

```
Copy-Item .env.example .env
```

`back-end/.env` is read at startup and ignored by git. A variable already set in the environment wins over the file, so `$env:PORT=4000; npm start` overrides a `PORT` in `.env`. Restart the back end after editing `.env`; `npm run dev` does not watch it. An invalid value stops startup with a message naming each setting and its rule.

| Setting | Default | Rule |
|---|---|---|
| `AGENT_DRIVER` | `claude` | The agent that runs turns: `claude`, or `scripted` for development and tests (see [The scripted agent](#the-scripted-agent)) |
| `AGENT_MAX_STEPS` | `60` | The most model calls one request may make: a whole number, 1 or more. A request that needs more stops with a plain message. `.env.example` explains the default |
| `AGENT_MAX_BUDGET_USD` | `10` | The most one request may spend, in US dollars: a number greater than 0, such as `2.5`. Claude applies it to the cost it reports at API prices, even when the account is billed by subscription; an agent that reports no cost is not limited by it |
| `AGENT_MAX_TURN_MINUTES` | `60` | The most wall-clock minutes one request may take: a number greater than 0 and at most 1440, such as `60` or `2.5`. Default: 60, above the longest real request (46 minutes). A request that runs longer is stopped, and changes made so far are kept |
| `PORT` | `3000` | A whole number from 1 to 65535. When you change it, start the front end with `API_TARGET=http://127.0.0.1:<port>` |
| `DATA_DIR` | `%LOCALAPPDATA%\CDK` on Windows, `~/.cdk` elsewhere | Where the database, workspaces, and builds are stored. A relative path is resolved against `back-end/` |
| `APP_ORIGIN` | `http://127.0.0.1:5173` | The origin the app is opened at, and the only one allowed to frame build previews: an http or https origin with no path. The default is the Vite dev server; set it to the back end's own origin when it serves the built app |
| `LAUNCH_TOKEN` | unset | Set by the desktop app at each launch. Every API request must then carry it in the `cdk_launch` cookie, which the app sets on its window. Leave unset in development |
| `APP_DIR` | unset | The built front end (`front-end/dist`) to serve at `/` on the back end's own origin, as the desktop app does. Set `APP_ORIGIN` to `http://127.0.0.1:<PORT>` with it. A relative path is resolved against `back-end/` |
| `LOG_LEVEL` | `info` | The least severe level written to the log: `fatal`, `error`, `warn`, `info`, `debug`, or `trace`. Instructor messages and agent replies are logged only at `debug` |
| `APP_VERSION` | unset | The Windows app's version, written to the log at startup. The app sets it |

`ANTHROPIC_API_KEY` is read by the Claude CLI, not by the back end.

The model and its effort are not settings here: each instructor chooses them in the app, through `GET` and `PATCH /api/settings` (see [docs/architecture.md](../docs/architecture.md#settings)).

### The scripted agent

`AGENT_DRIVER=scripted` replaces the agent with fixed turns that make no AI calls, so the real runner, build service, QA gate, and event stream run end to end for free. A marker in the instructor's message picks the scenario, and the same scenario always gives the same events and files. Markers shared with the front end's stub behave the same in both, so a browser spec runs against either. In a `topic` project the scripted agent builds from the content-topic starter instead of the SCORM starter. For a project with no avenue it first sets one with `set_format`: `topic` when the message mentions a content topic or student and instructor views, and `scorm` otherwise. A message containing "with design suggestions", the front-end stub's phrase, records the stub's two suggestions with `record_suggestions`, together with any marker below, and the reply mentions them in one sentence. It reports three models for the settings: `standard`, the default, with every effort level; `quick`, with `low` and `medium`; and `plain`, with only the default effort.

| Marker | Turn in a `scorm` project | Turn in a `topic` project |
|---|---|---|
| none | Writes a workplace safety quiz that passes the QA gate | Writes a lab safety orientation, with instructor notes, that passes the QA gate |
| `[qa-fail]` | Writes a quiz that marks itself completed on load, which the QA gate rejects | Writes a page that loads its data with a static script tag, which the QA gate rejects |
| `[follow-up]` | Adds two questions to the quiz, so the next build is a new version | Adds a reminder to the instructor notes, so the next build is a new version |
| `[turn-fail]` | Fails with `agent_error` | The same |
| `[signed-out]` | Fails with `agent_signed_out` | The same |
| `[busy]` | Fails with `agent_busy` | The same |
| `[long-step]` | Goes silent for 20 seconds, then finishes like the default turn | The same |
| `[cancelled]` | Ends as `cancelled` | The same |

### Logs

The back end writes its log to `DATA_DIR/logs/` (`%LOCALAPPDATA%\CDK\logs` by default), one JSON record per line, in files named `cdk.<yyyy-MM-dd>.<n>.log`. The same records also go to the terminal in a readable form. In the Windows app, **Help > Open logs folder** opens the folder. `LOG_LEVEL` sets the least severe level written.

What is logged:

| Records | Fields that link them |
|---|---|
| `back-end starting`, with the app version, the data folder, and the settings, then `back-end stopping`, with what stopped it, and `back-end stopped` | |
| `Request completed` for each response: method, path without the query, status, and duration | `reqId` |
| `Unexpected error`, with the error and its stack, for each `internal_error` | `reqId` |
| `Turn queued`, `Turn started` with the model and effort it runs on, `Turn cancel requested`, `Turn completed`, `Turn cancelled`, and `Turn failed` with its code and the technical detail the instructor never sees | `reqId` on `Turn queued` and `Turn cancel requested`, then `projectId` and `turnId` |
| `Agent sign-in started`, and `Claude sign-in ended` with its exit code | `reqId` on the first |
| `Settings changed`, with the instructor's new model and effort, and `Claude models could not be listed`, with the error | `reqId` on the first |
| `Build created` and `Build checked`, with the status, the QA result, and any error code, and `Build error` with the technical detail of a failed copy or QA gate run | `projectId`, `turnId`, and `buildId` |
| `A CDK tool failed`, and `Agent process error output` for what the agent process writes to standard error | the tool, or the workspace |
| `File uploaded`, with the file's type and size, and `File not accepted`, with the reason (`type` or `empty`) and the size. A file over 20 MB is refused before it is read, so only its `Request completed` record shows it | `reqId`, `projectId`, and `fileId` |
| `Project deleted`, with `agentSessions`, the number of the agent's saved sessions deleted, and never the title. Warnings when the project's session can't be closed, its agent sessions can't be deleted, or its folder can't be removed; the last two leave the folder for the next start | `reqId` and `projectId` |
| `Leftover project folder removed` at startup, for each folder a delete left behind, or `Leftover project folder could not be removed` | `projectId` |
| `Instructor message` and `Agent reply`, with their text, and `Uploaded file name`, at `debug` only | `turnId` and `messageId`, or `fileId` |

Every response carries its request ID in `X-Request-Id`, and an `internal_error` body repeats it as `error.requestId`, so a failed request can be found by searching the log for its ID. From there, `turnId` and `buildId` lead to the turn the request queued and the build the turn made.

What never reaches the log:

- **Request headers.** A request record holds only the fields above, so authorization, cookie, and launch-token headers are never written.
- **Secrets in the settings.** The startup record lists the validated settings field by field, never the environment, and leaves out `LAUNCH_TOKEN`. `LOGGED_SETTINGS` in `config.ts` must say for every setting whether it is logged, so a new setting can't be logged by accident. `ANTHROPIC_API_KEY` and the agent's sign-in are never read into the settings.
- **Message text and file names**, below `debug`.

The folder stays small. A new file starts each day and whenever the current one reaches 10 MB. Each rotation keeps the 13 newest older files, and files last written more than 14 days ago are deleted at startup and after each rotation. The folder holds at most about 14 files of 10 MB, plus one file for each day the back end starts without rotating.

**Why pino.** The log uses [pino](https://getpino.io) with [pino-http](https://github.com/pinojs/pino-http), and [pino-pretty](https://github.com/pinojs/pino-pretty) from the pino project, and [pino-roll](https://github.com/mcollina/pino-roll) from pino's author. pino writes structured JSON records by default, and pino-http gives every request an ID, a child logger, and its duration. [winston](https://github.com/winstonjs/winston) is the main alternative, with `winston-daily-rotate-file` for rotation, but its JSON output, request logging (through `express-winston` or `morgan`), and request IDs would each need extra setup. Neither rotation package deletes old files by age when a desktop app starts each morning and closes each evening: pino-roll deletes only by count and only when it rotates. So `log-file.ts` also deletes files older than 14 days itself. The file and console streams run in-process rather than as pino transports in worker threads, so they work unchanged in the packaged app. Writes are synchronous, so a record is on disk before the desktop app can end the back end's process.

## Scripts

- `npm start` — run the server from source
- `npm run dev` — run the server from source, restarting on change
- `npm run build` — compile `src/` to `dist/` for the desktop app, which runs `dist/server.js` without tsx
- `npm test` — run all unit and integration tests in `src/` (excludes live tests)
- `npm run test:unit` — run only unit tests (`*.test.ts`)
- `npm run test:int` — run only integration tests (`*.int.test.ts`)
- `npm run test:live` — run only live agent tests (`*.live.test.ts`); requires a signed-in Claude CLI
- `npm run lint` — ESLint over `src/` (`kit/` is excluded; it's plain JS with its own conventions)
- `npm run typecheck` — `tsc --noEmit`
- `npm run db:generate` — generate a Drizzle migration from `src/db/schema.ts` into `drizzle/`, after changing the schema

## Inside `src/`

- `server.ts` — wires the real dependencies (`buildDeps`) and starts `createApp(deps)` listening on `127.0.0.1`
- `app.ts` — `createApp(deps)`: the Express app, without listening
- `deps.ts` — the `Deps` type: one field per service, repository, and driver the app needs
- `identity.ts` — the auth middleware; sets `req.user` to the local-mode stub user
- `errors.ts` — the error classes and the error-handling middleware, mapping to the `{ error: { code, message, nextStep, details?, requestId? } }` envelope
- `log.ts` — the back end's logger, `log`; `log-file.ts` sends it to the rotating log file and the terminal, and deletes expired files ([Logs](#logs))
- `request-log.ts` — gives each request its ID and `X-Request-Id`, and logs each response
- `config.ts` — loads `back-end/.env` and validates the settings in the environment
- `db/` — the Drizzle schema, migrations, `openDb`, and the repositories
- `routes/` — one file per resource's routes, each calling one service
- `preview/` — the preview origin, `http://preview.localhost:<PORT>`: the emulator player and the files of ready builds, kept off the app's origin
- `services/` — the project, turn, message, file, workspace, and build services the routes and the pipeline call, and the project claims that keep work on one project from overlapping
- `agent/` — the `AgentDriver` interface, the Claude driver, and `createAgentDriver`, which builds the driver `AGENT_DRIVER` names
- `pipeline/` — the runner and the session service, emitting events to the event stream
- `deploy/` — the D2L API client; see its own README for why this is the piece most likely to need real design work

Wiring lives in one `createApp(deps)` function; `server.ts` calls it with real dependencies, tests call it with fakes. Full design in [`../docs/architecture.md`](../docs/architecture.md).
