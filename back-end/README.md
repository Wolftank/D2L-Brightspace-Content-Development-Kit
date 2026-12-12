# back-end

The back end is an Express service that runs on the instructor's computer. It stores projects, runs each request with the agent, builds the output, checks each build with the QA gate in `kit/`, serves previews, and turns QA findings into plain language for the front end. This README covers running it, its settings, the scripted agent, its logs, and its scripts. Its design is in [docs/architecture.md](../docs/architecture.md), and installing the repository is in the [root README](../README.md#for-developers-run-test-and-release-cdk).

`kit/` is the D2L Content Development Kit: the skills, the QA gate, the emulator, and the probes ([its README](kit/README.md)). It is plain CommonJS JavaScript, with its own `kit/package.json`, and is not part of the TypeScript build, lint, or tests below.

## Run the back end

In `back-end/`:

```powershell
npm start
```

`npm start` runs the server from source on `http://127.0.0.1:3000` and logs its address and data folder. `npm run dev` does the same and restarts the server when a file under `src/` changes. A restart ends a running request as `interrupted`, so use `npm start` for real requests.

The agent needs a Claude sign-in on this computer, or `ANTHROPIC_API_KEY` in the environment or in `.env`. `GET /api/me` reports whether it is signed in, and the app's **Sign in to Claude** starts the sign-in in the browser. To run without Claude, use [the scripted agent](#the-scripted-agent).

## How it is organized

Each concern has one home. All wiring is in one `createApp(deps)` function: `server.ts` calls it with the real dependencies and listens on `127.0.0.1`, and tests call it with fakes. In `src/`:

| Path | What it holds |
|---|---|
| `server.ts` | Builds the real dependencies (`buildDeps`) and starts the server |
| `app.ts` | `createApp(deps)`: the Express app, without listening |
| `deps.ts` | The `Deps` type: one field per service, repository, and driver the app needs |
| `config.ts` | Loads `back-end/.env` and validates the settings |
| `identity.ts` | Sets `req.user` to the app's single user |
| `origin-guard.ts` | Refuses requests from any host, origin, or program but the app's (see [HTTP API](../docs/architecture.md#http-api)) |
| `errors.ts` | The error classes, and the middleware that answers with the `{ error: { code, message, nextStep, details?, requestId? } }` envelope |
| `log.ts`, `log-file.ts`, `request-log.ts` | The logger, its rotating file, and each request's ID and record ([Logs](#logs)) |
| `kit.ts` | Where the kit is, and which skills a project gets |
| `db/` | The Drizzle schema, `openDb`, and the repositories. Migrations are in `back-end/drizzle/` |
| `routes/` | HTTP only: each route parses and validates its input with zod, calls one service, and shapes the response. One file per resource ([its README](src/routes/README.md)) |
| `preview/` | The preview origin's routes, chosen by the `Host` header: the emulator player and the files of ready builds |
| `services/` | The project, avenue, turn, message, file, workspace, build, restore, and settings services, and the project claims that keep work on one project from overlapping. Services take plain arguments, never `req` or `res` |
| `agent/` | The driver interface, the Claude driver, the scripted agent, and the project instructions ([its README](src/agent/README.md)) |
| `pipeline/` | The runner, the session service, and the event service ([its README](src/pipeline/README.md)) |
| `tools/` | The `cdk` tools the agent calls, served in-process |

The kit's `qa/` holds the QA gate, which the build service runs, and the emulator and tenant profile, which `preview/` serves. `tools/` also reads the tenant profile.

## The scripted agent

`AGENT_DRIVER=scripted` replaces Claude with fixed turns that make no AI calls, so the real runner, build service, QA gate, and event stream run end to end for free. The front end's browser tests against the real back end use it.

- A marker in the instructor's message picks the scenario, and the same scenario always gives the same events and files.
- Markers shared with the front end's stub behave the same in both, so a browser test runs against either.
- In a `topic` project it builds from the content-topic starter instead of the SCORM starter.
- In a project with no avenue it first sets one with `set_format`: `topic` when the message mentions a content topic or student and instructor views, and `scorm` otherwise.
- A message containing "with design suggestions", the stub's phrase, records the stub's two suggestions with `record_suggestions`, together with any marker below, and the reply mentions them in one sentence.
- It reports three models for the settings: `standard`, the default, with every effort level; `quick`, with `low` and `medium`; and `plain`, with only the default effort.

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

## Settings

Every setting is optional. To change one, copy the example in `back-end/` and uncomment its line:

```powershell
Copy-Item .env.example .env
```

- `back-end/.env` is read at startup and ignored by git.
- A variable already set in the environment wins over the file, so `$env:PORT = '4000'; npm start` overrides a `PORT` in `.env`.
- Restart the back end after editing `.env`; `npm run dev` doesn't watch it.
- An invalid value stops startup with a message naming each setting and its rule.

| Setting | Default | Rule |
|---|---|---|
| `AGENT_DRIVER` | `claude` | The agent that runs turns: `claude`, or `scripted` for development and tests ([The scripted agent](#the-scripted-agent)) |
| `AGENT_MAX_STEPS` | `60` | The most model calls one request may make: a whole number, 1 or more. A request that needs more stops with a plain message. `.env.example` explains the default |
| `AGENT_MAX_BUDGET_USD` | `10` | The most one request may spend, in US dollars: a number greater than 0, such as `2.5`. Claude applies it to the cost it reports at API prices, even when the account is billed by subscription |
| `AGENT_MAX_TURN_MINUTES` | `60` | The most wall-clock minutes one request may take: a number greater than 0 and at most 1440, such as `60` or `2.5`. Default: 60, above the longest real request (46 minutes). A request that runs longer is stopped, and changes made so far are kept |
| `PORT` | `3000` | A whole number from 1 to 65535. When you change it, start the front end with `API_TARGET=http://127.0.0.1:<port>` |
| `DATA_DIR` | `%LOCALAPPDATA%\CDK` on Windows, `~/.cdk` elsewhere | Where the database, workspaces, builds, and logs are stored. A relative path is resolved against `back-end/` |
| `APP_ORIGIN` | `http://127.0.0.1:5173` | The origin the app is opened at, and the only one allowed to frame build previews: an http or https origin with no path. The default is the Vite dev server; set it to the back end's own origin when it serves the built app |
| `LAUNCH_TOKEN` | unset | Set by the desktop app at each launch. Every API request must then carry it in the `cdk_launch` cookie, which the app sets on its window. Leave it unset in development |
| `APP_DIR` | unset | The built front end (`front-end/dist`) to serve at `/` on the back end's own origin, as the desktop app does. Set `APP_ORIGIN` to `http://127.0.0.1:<PORT>` with it. A relative path is resolved against `back-end/` |
| `LOG_LEVEL` | `info` | The least severe level written to the log: `fatal`, `error`, `warn`, `info`, `debug`, or `trace`. Instructor messages and agent replies are logged only at `debug` |
| `APP_VERSION` | unset | The desktop app's version, written to the log at startup. The app sets it |

`ANTHROPIC_API_KEY` is read by the Claude CLI, not by the back end.

The model and its effort are not settings here. Each instructor chooses them in the app, through `GET` and `PATCH /api/settings` ([Settings](../docs/architecture.md#settings)).

## Logs

The back end writes its log to `DATA_DIR/logs/` (`%LOCALAPPDATA%\CDK\logs` by default), one JSON record per line, in files named `cdk.<yyyy-MM-dd>.<n>.log`. The same records also go to the terminal in a readable form. In the desktop app, **Help > Open logs folder** opens the folder; the back end reports the folder to the app at startup.

Records about the same request, turn, or build share its ID, so the technical detail behind an error an instructor sees can be found:

- Every response carries its request ID in `X-Request-Id`, and an `internal_error` body repeats it as `error.requestId` ([API errors](../docs/architecture.md#api-errors)). Search the log for that ID.
- From there, `turnId` and `buildId` lead to the turn the request queued and the build the turn made.
- A failed turn's record holds the technical detail that the instructor's message leaves out.

| Records | Fields that link them |
|---|---|
| `back-end starting`, with the app version, the data folder, and the settings, then `back-end stopping`, with what stopped it, and `back-end stopped` | |
| `Request completed` for each response: method, path without the query, status, and duration | `reqId` |
| `Unexpected error`, with the error and its stack, for each `internal_error` | `reqId` |
| `Turn queued`, `Turn started` with the model and effort it runs on, `Turn cancel requested`, `Turn completed`, `Turn cancelled`, and `Turn failed` with its code and the technical detail the instructor never sees | `reqId` on `Turn queued` and `Turn cancel requested`, then `projectId` and `turnId` |
| `Agent sign-in started`, and `Claude sign-in ended` with its exit code | `reqId` on the first |
| `Settings changed`, with the instructor's new model and effort, and `Claude models could not be listed`, with the error | `reqId` on the first |
| `Build created` and `Build checked`, with the status, the QA result, and any error code, and `Build error` with the technical detail of a failed copy or QA gate run | `projectId`, `turnId`, and `buildId` |
| `A CDK tool failed` at `error`, and `Agent process error output` at `warn` for what the agent process writes to standard error | the tool, or the workspace |
| `File uploaded`, with the file's type and size, and `File not accepted`, with the reason (`type` or `empty`) and the size. A file over 20 MB is refused before it is read, so only its `Request completed` record shows it | `reqId`, `projectId`, and `fileId` |
| `Project deleted`, with `agentSessions`, the number of the agent's saved sessions deleted, and never the title. Warnings when the project's session can't be closed, its agent sessions can't be deleted, or its folder can't be removed; the last two leave the folder for the next start | `reqId` and `projectId` |
| `Leftover project folder removed` at startup, for each folder a delete left behind, or `Leftover project folder could not be removed` | `projectId` |
| `Instructor message` and `Agent reply`, with their text, and `Uploaded file name`, at `debug` only | `turnId` and `messageId`, or `fileId` |

What never reaches the log:

- **Request headers.** A request record holds only the fields above, so authorization, cookie, and launch-token headers are never written.
- **Secrets in the settings.** The startup record lists the validated settings field by field, never the environment, and leaves out `LAUNCH_TOKEN`. `LOGGED_SETTINGS` in `config.ts` must say for every setting whether it is logged, so a new setting can't be logged by accident. `ANTHROPIC_API_KEY` and the agent's sign-in are never read into the settings.
- **Message text and file names**, below `debug`.

**Rotation.** A new file starts each day and whenever the current one reaches 10 MB. Each rotation keeps the 13 newest older files, and files last written more than 14 days ago are deleted at startup and after each rotation. The folder holds at most about 14 files of 10 MB, plus one file for each day the back end starts without rotating.

**Why pino.** The log uses [pino](https://getpino.io) with [pino-http](https://github.com/pinojs/pino-http), [pino-pretty](https://github.com/pinojs/pino-pretty), and [pino-roll](https://github.com/mcollina/pino-roll).

- pino writes structured JSON records by default, and pino-http gives every request an ID, a child logger, and its duration.
- [winston](https://github.com/winstonjs/winston), the main alternative, would need extra setup for each of those: JSON output, request logging through `express-winston` or `morgan`, and request IDs, plus `winston-daily-rotate-file` for rotation.
- Neither rotation package deletes old files by age when a desktop app starts each morning and closes each evening: pino-roll deletes only by count, and only when it rotates. So `log-file.ts` deletes files older than 14 days itself.
- The file and console streams run in-process rather than as pino transports in worker threads, so they work unchanged in the packaged app.
- Writes are synchronous, so a record is on disk before the desktop app can end the back end's process.

## Scripts

| Script | What it does |
|---|---|
| `npm start` | Runs the server from source |
| `npm run dev` | Runs the server from source, restarting on change |
| `npm run build` | Compiles `src/` to `dist/` for the desktop app, which runs `dist/server.js` without tsx |
| `npm test` | Runs the unit and integration tests in `src/`, not the live tests |
| `npm run test:unit` | Runs only the unit tests (`*.test.ts`) |
| `npm run test:int` | Runs only the integration tests (`*.int.test.ts`) |
| `npm run test:live` | Runs only the live tests (`*.live.test.ts`), which make real, billed Claude requests and need a Claude sign-in |
| `npm run lint` | Runs ESLint over `src/`; `kit/` has its own conventions and is left out |
| `npm run typecheck` | Runs `tsc --noEmit` |
| `npm run db:generate` | Generates a Drizzle migration in `drizzle/` from `src/db/schema.ts`, after a schema change |

[AGENTS.md](../AGENTS.md#test-conventions) says which kind of test goes in which file.
