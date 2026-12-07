# Architecture

> **Status: proposal for team review** (drafted 2026-09-10). This file is the contract the front-end and back-end tracks build against. Change it by PR. Keeping it accurate matters more than keeping it complete. What was verified about each agent is in [drivers.md](drivers.md); the words used throughout are defined in [Terms](#terms) at the end.

## The split

The app is two programs, built by two tracks, that meet only at the HTTP API and the event stream defined in this document. Both import the same contract as TypeScript types from `packages/contract/` (`@cdk/contract`); a change to the contract updates this document and that package in the same PR.

- **Front end** — the browser app. Per project it shows the chat, a small configurator (title, target course, source files), a build panel (preview, QA gate findings, suggestions), and a deployment confirmation. It renders what the back end returns and runs no checks itself. V1 ships one text box; the full chat uses the same API, so nothing below changes when the UI grows.
- **Back end** — an Express service. Owns identity, projects, chats, turns, builds, deployments, the QA gate, and the D2L client. It drives the agent (Claude first, Copilot later) through a driver in `back-end/src/agent/`, and exposes its own capabilities to the agent as tools. The agent decides, per message, whether to edit the output, run a check, create a build, or just answer. The same code runs in local mode and in hosted mode (see [Modes](#modes)).

The instructor is not a developer. They make exactly one kind of decision in the whole flow, confirming a deployment, and they make it in the build panel, not the chat. The agent never asks them to approve a tool.

## Resource model

The resource model is what the back end stores and the HTTP API exposes, and how those things relate. Everything an instructor does creates or changes one of them. A project holds one chat. Messages, turns, files, builds, and events all hang off it.

```
User ─┬─ Settings
      └─< Project ─┬─< Message
                   ├─< Turn
                   ├─< File
                   ├─< Build ─< Deployment
                   └─< Event   (append-only, one sequence per project)
```

| Resource | Fields (abridged) | Notes |
|---|---|---|
| **User** | `id, displayName, email?, role` | One row in local mode |
| **Settings** | `userId, model?, effort?` | The instructor's model and effort. No row, or a null field, means the agent's default |
| **Project** | `id, ownerId, title, avenue?, targetCourse?, sessionId?, createdAt, updatedAt` | `avenue` may stay null until the agent's router skill settles it. `sessionId` is the agent's identifier for this project's session, used to reopen it. `updatedAt` is when the project was last used, which orders the project list |
| **Message** | `id, projectId, seq, role, content[], turnId?, createdAt` | `role` is `instructor \| agent`. `content` is a list of blocks (below) |
| **Turn** | `id, projectId, messageId, replyId?, status, startedAt?, finishedAt?, error?, usage?` | `messageId` is the instructor's message, `replyId` the final agent message; earlier agent messages in the same turn share its `turnId`. `status` is `queued \| running \| completed \| failed \| cancelled` |
| **File** | `id, projectId, name, mime, size, createdAt` | Instructor uploads: syllabus, assignment text, images. `name` is the name it was uploaded with, cleaned for display, and never a path on disk. `mime` is decided by the file's content: `application/pdf`, Word's `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `text/plain`, `image/png`, or `image/jpeg`. `size` is in bytes. `ProjectFile` in `@cdk/contract` |
| **Build** | `id, projectId, version, status, avenue, qa, error?, outputHash?, suggestions, restoredFromVersion?, turnId?, createdAt` | `status` is `checking \| ready \| failed`. `restoredFromVersion` is the earlier version a restore made the build from, otherwise null. `outputHash` is the hash of the output the build copied, null while `checking` and when the copy failed. `qa` is `{ passed, findings[] }`, each finding `{ rule, severity, file, line, message, because?, explanation }`, or null until the QA gate reports and when it produced no usable report. A finding's `message` and `because` are technical; its `explanation` says in plain language what the finding means for students and what the instructor can do. `error` is `{ code, message, nextStep }` explaining why a build is `failed` (see [Errors](#errors)), otherwise null. `suggestions` lists up to three optional design suggestions, most useful first, each `{ framework, principle, suggestion, reason }`: `framework` is `tilt` with `principle` `Purpose`, `Task`, or `Criteria`, or `udl` with `Engagement`, `Representation`, or `Action & Expression`. It is empty when there are none, and never affects the build's status, QA report, or download |
| **Deployment** | `id, buildId, status, targetCourse, location?, verification?, turnId?, confirmedAt?, createdAt` | `status` is `requested \| confirmed \| deploying \| verified \| failed`. Only the instructor moves it past `requested` |
| **Event** | `seq, projectId, turnId?, kind, payload, ts` | What the event stream carries. Replayable by `seq` |

Message content blocks:

```ts
type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'file'; fileId: string }               // instructor attachment
  | { type: 'build_ref'; buildId: string }         // agent: "here is build 3"
  | { type: 'deployment_ref'; deploymentId: string };
```

Storage: one SQLite database in the app-data folder. Per project on disk:

```
<dataDir>/projects/<projectId>/
  workspace/                where the agent works
    files/                  instructor uploads, as <fileId>.<ext>; a Word file's text as <fileId>.txt
    out/                    the output; the only thing a build copies
  builds/<version>/         builds: copies of out/ with qa.json
  restore/                  only while a restore runs: the files going into out/, then the ones they replace
```

Anything agent-specific inside the workspace, such as Claude's `.claude/` directory and `CLAUDE.md`, is written by the driver when it opens a session, never by provisioning. See [Workspaces](#workspaces).

## HTTP API

The HTTP API is the request/response contract between the front end and the back end. The front end is its only client, and everything the front end can do goes through it, except receiving live progress, which is the event stream's job.

All routes are under `/api`, JSON in and out. One auth middleware runs before every route and sets `req.user`: in local mode it returns the single OS user, in hosted mode it reads the cookie set by the OIDC login. Every query below the middleware filters on `req.user.id`, so hosted mode is a WHERE clause, and local mode is the same code with one instructor.

Errors use one envelope: `{ "error": { "code": "...", "message": "...", "nextStep": "...", "details"?: {}, "requestId"?: "..." } }` with the usual status codes. [Errors](#errors) lists each code. Lists are cursor-paginated (`?cursor=&limit=`).

Every response from the back end, on the app origin and the preview origin, carries an `X-Request-Id` header: a new ID the back end gives each request and writes on that request's records in the server log. An `X-Request-Id` sent by the client is ignored.

Only the app may call the API. A request gets `403 forbidden` when its `Host` is anything but the back end's loopback names (`127.0.0.1`, `localhost`, `[::1]`) or the app origin's host, which stops DNS rebinding, or when it carries an `Origin` other than the app origin, which covers other websites and build previews. In the desktop app it also needs the launch token: the app makes a new one at each launch, gives it to the back end as `LAUNCH_TOKEN`, and sets it on its window as the `cdk_launch` cookie, HttpOnly and SameSite=Strict. Every request from the window carries it, the event stream and downloads included, and other programs on the computer don't have it.

### Identity

Who is calling, and which agent this install runs.

```
GET  /api/me              → { user, mode: 'local'|'hosted', agent: { name, ok, detail? } }
POST /api/agent/sign-in   → 202
GET  /api/health
```

`agent.ok` is whether the agent is signed in, read from its stored login without a request to its provider. `POST /api/agent/sign-in` starts the agent's own sign-in, which opens in the instructor's browser. A second call replaces a sign-in still waiting, and a waiting sign-in ends when the back end shuts down.

### Settings

The instructor's model and effort, which each of their requests runs on.

```
GET   /api/settings   → { settings: { model, effort }, models }
PATCH /api/settings   { model?, effort? } → { settings }
```

`models` lists the models the instructor's agent account can use, as the agent reports them, each `{ id, resolvesTo?, name, description, efforts }`. `id` is what `settings.model` is set to when the instructor picks the model, and `resolvesTo` is the full model id an alias such as `sonnet` stands for. `efforts` is the effort levels it supports, `low`, `medium`, `high`, `xhigh`, or `max`, and is empty for a model that runs only the agent's default effort. When the agent can't list its models, such as while it is signed out, `models` is empty and the settings still load. Listing them makes no request to the agent's provider; the back end keeps the list until a sign-in from the app ends.

`settings.model` is the agent's default model, `claude-sonnet-5-5` for Claude, until the instructor chooses one. `settings.effort` is null for the agent's default effort, which sends no effort to the agent. The settings are stored per instructor, so they survive a restart.

`PATCH` keeps a field it omits and checks the result against `models`. A model `settings.model` matches by its `id` or its `resolvesTo`. It answers `400 invalid_request`, with `details.field` naming `model` or `effort`, when:

- the model is not in `models` and is not the default model, which is always allowed, so an empty list allows only the default
- the effort is not null and not one the model supports, so the default model with no matching model in the list allows only the default effort

A change to the model alone keeps the effort, so it fails when the new model doesn't support that effort.

A change applies from the instructor's next request in every project, including a project whose agent session is still open: the runner reads the project owner's settings when a turn starts and sends them with the turn, and the driver applies them to that turn alone. A running request finishes with the settings it started with.

### Projects and files

Creating and managing projects, and the instructor's uploads into them.

```
GET    /api/projects                        → { items: { project, latestBuild }[] }
POST   /api/projects                        { title, targetCourse?, avenue? } → 201 { project }
GET    /api/projects/:projectId             → { project, builds: [summary], latestDeployment?, activeTurn? }
PATCH  /api/projects/:projectId             { title?, targetCourse?, avenue? } → { project }
DELETE /api/projects/:projectId             → 204
POST   /api/projects/:projectId/files       multipart → 201 { file }
GET    /api/projects/:projectId/files       → { items: File[] }
```

`GET /api/projects` lists the caller's projects, most recently used first, each with its latest build summary `{ id, version, status, createdAt }`, or null before its first build. It returns every project, with no paging. A project's `updatedAt` is when it was last used: it is set when the project is created, when it is renamed or its avenue changes, when a message is sent, and when a build finishes.

`POST /api/projects/:projectId/files` takes one file per request, in the `file` field of a `multipart/form-data` body, and answers `201 { file }`, the File. A PDF, a Word document (.docx), a text file, a PNG, or a JPG of up to 20 MB is accepted. Its content decides its type; the name and the declared type are ignored, so a renamed program is refused. A PDF, Word, PNG, or JPG file must carry that format's signature, and a file with none is text only when it is valid UTF-8 with no NUL character, which leaves out UTF-16 text. Any other file, an empty file, a file over 20 MB, and a Word file that can't be read get `422 file_not_accepted`, with `details.reason` set to `type`, `empty`, or `too_large`. A body without exactly one file in `file`, or with any other field, gets `400 invalid_request`. The file is stored in the workspace's `files/` under its new id, with the extension of its type; a Word file's text is stored beside it as `<fileId>.txt` for the agent. The name it was uploaded with is kept only as data: its last segment after `/` or `\`, in NFC, without control or format characters, trimmed, and cut to 255 characters keeping a short extension, or `file` when nothing is left. `GET /api/projects/:projectId/files` lists the project's files, oldest first, with no paging. Both answer `404 not_found` for another instructor's project or an unknown one. A project's files are removed with its directory.

In V1, `POST /api/projects` takes `{ title, avenue? }`. `title` is trimmed and must not be blank, `avenue` is `scorm` (a SCORM package) or `topic` (a content topic), the type `BuildableAvenue` in `@cdk/contract`; without it the project's avenue is null and the agent picks one (see [Tools](#tools)). Any other field, `targetCourse` included, is ignored. `PATCH /api/projects/:projectId` takes `{ title?, avenue? }`, at least one of them, and answers `{ project }`; any other field is ignored, so a body with neither gets `400 invalid_request`. A `title` follows the rule for creating a project, renames the project, and sends `project.updated`. A rename is allowed while a turn is active, since a turn reads the title when it starts, and later downloads are named after the new title. An `avenue` replaces `out/` with the avenue's starter, stores the avenue, and sends `project.updated`. The project's builds stay, and the next request rebuilds in the new avenue. A project that already has the avenue is returned as it is, and a project with a `queued` or `running` turn gets `409 turn_active`. While a format change or a restore is at work, a message, an upload, a delete, a format change, or a restore for the project gets `409 project_changing`, so no turn starts on output that is being replaced, and a format change, a restore, or a delete while a file is being uploaded gets `409 file_uploading`. A body with both changes the avenue first, so a refused avenue change renames nothing. Responses carry every field of a resource; a field a later layer fills, such as a project's `targetCourse`, is null. In `GET /api/projects/:projectId`, `builds` lists summaries `{ id, version, status, createdAt }`, oldest first, and `activeTurn` is present only while a turn is `queued` or `running`.

`DELETE /api/projects/:projectId` deletes the project and answers `204` with no body. It deletes the project's rows, its messages, turns, files, builds, and events included, the agent's saved sessions for its workspace, and its directory, and ends its event stream. The project leaves the list at once; a directory that can't be removed is removed at the next start (see [Workspaces](#workspaces)). Another instructor's project or an unknown one gets `404 not_found`, and a project with a `queued` or `running` turn gets `409 turn_active`, so a running request is stopped first. While the delete is at work, any other request for the project gets `404 not_found`.

### Chat

Reading the conversation, sending a message, and controlling the turn it starts.

```
GET    /api/projects/:projectId/messages    ?cursor=&limit= → { items: (Message & { turn? })[], nextCursor? }
POST   /api/projects/:projectId/messages    { content: ContentBlock[] }
                                            → 202 { message, turn }
                                            → 409 { error.code: 'turn_active', details: { turnId } }
POST   /api/turns/:turnId/cancel            → 202
```

Posting a message never blocks on the agent. It stores the message, creates a queued turn, and returns. Progress arrives on the event stream. One turn runs per project at a time; the client disables send while `activeTurn` exists.

`POST /api/projects/:projectId/messages` takes `content` holding at least one `{ type: 'text', text }` block and up to 10 `{ type: 'file', fileId }` blocks, each naming a different file uploaded to the same project. Each `text` is trimmed and must not be blank. Any other block or shape, an eleventh file, or the same file twice gets `400 invalid_request`, and any other field is ignored. A `fileId` that is unknown or belongs to another project gets `400 invalid_request` with `details.fileIds` naming each one. Blocks are stored in the order sent, so the message list returns them as they are; the chat shows a file block's name from `GET /api/projects/:projectId/files`. A body over 100 KB of JSON gets `413 payload_too_large`. The message and its turn are stored together, or not at all when the project already has a `queued` or `running` turn, which the `409 turn_active` names.

`POST /api/turns/:turnId/cancel` cancels a `queued` or `running` turn in one of the caller's projects, as Runner rule 5 describes, and answers `202` with no body without waiting for the turn to end; its end arrives as `turn.cancelled`. A turn that has already ended is left as it is and still gets `202`, so a second click is harmless. An unknown turn, or one in another instructor's project, gets `404 turn_not_found`.

`GET /api/projects/:projectId/messages` lists the project's instructor and agent messages, oldest first. Each instructor message carries `turn: { id, status, error }`, the turn it started: `status` is the turn's status as stored, `queued` included, and `error` is the failed turn's `{ code, message, nextStep }`, otherwise null. A failed or cancelled turn has no agent reply. Agent messages carry no `turn`. `limit` is 1 to 200 and defaults to 100, so one page covers a normal conversation. `nextCursor` is present only when more messages follow; passing it back as `cursor` returns the next page. Any other `limit` or `cursor` gets `400 invalid_request`.

### Builds and deployments

Reading builds, creating one without the agent, and the human gate for deployments.

```
GET    /api/projects/:projectId/builds        → { items: Build[] }
POST   /api/projects/:projectId/builds        { note? } → 202 { build }     instructor-triggered, no agent involved
GET    /api/builds/:buildId                   → { build, deployments: [] }
GET    /api/builds/:buildId/download          the build as a zip, for manual upload
POST   /api/builds/:buildId/restore           → { build }     a new build from this build's files
POST   /api/builds/:buildId/deploy            { targetCourse?, confirm: true } → 202 { deployment }
GET    /api/deployments/:deploymentId         → { deployment }
```

The download is an attachment named `<title>-v<version>.zip`, with the project's title folded to lowercase ASCII letters and digits joined by dashes (`build` when none are left). It is refused with `404 build_not_found` for a build that doesn't exist, `409 build_not_ready` while the build is `checking`, `409 build_failed` when it failed, and `409 build_incomplete` when a file the build needs is missing: for a SCORM package, `imsmanifest.xml` or a file it declares; for a content topic, a file one of its pages references, found by the QA gate's own `shared/missing-assets` rule. A SCORM package's zip has `imsmanifest.xml` at its root, and a content topic's zip has its pages and files at its root.

`POST /api/builds/:buildId/restore` puts an earlier version back. It replaces `out/` with the files of a `ready` build and builds them as a new version, which goes through the QA gate like any build, carries the restored build's `suggestions`, and names its version in `restoredFromVersion`. Earlier builds are never changed, and output that is in no build is discarded. It answers `{ build }` once the new build is checked, so the build has its final status. A build in the project's other avenue also sets the project's avenue and sends `project.updated`. When `out/` and the latest build already hold the build's files, nothing changes and the answer is the latest build. A restore is refused as a download is, with `404 build_not_found`, `409 build_not_ready`, or `409 build_failed`, and as a format change is, with `409 turn_active`, `409 project_changing`, or `409 file_uploading`.

`POST /builds/:id/deploy` is the **human gate**. The agent can propose a deployment; only this call, made by the instructor, executes one. The D2L write happens in `back-end/src/deploy/`, never inside the agent.

### Preview origin

Previews are served on their own origin, so an activity's scripts never run on the app's origin, where they could call the API or reach into the app's page. Locally the preview origin is `http://preview.localhost:<PORT>`: the back end's own port, under a hostname browsers resolve to this computer. The back end tells the two apart by the `Host` header. The preview origin serves only these routes, and the app origin serves none of them. When the back end also serves the built app (the `APP_DIR` setting, as in the desktop app), the app origin is `http://127.0.0.1:<PORT>` and the app finds the preview origin on its own port; under the Vite dev server, `VITE_PREVIEW_ORIGIN` names it.

```
GET    /preview/player.html?buildId=&attempt=&parentOrigin=&avenue=&role=   the emulator player; 403 unless parentOrigin is the app origin
GET    /preview/player.js, /preview/player.css, /preview/topic.js            the player's scripts and style, from back-end/preview/
GET    /preview/d2l-emulator.js, /preview/tenant-profile.json                the kit's emulator and tenant profile, unchanged
GET    /api/builds/:buildId/preview/*                                        a file of a ready build; index.html is the launch page of a SCORM build
GET    /content/:term/:ou-:buildId/*                                         a file of a ready topic build, at D2L's content path; index.html is its launch page
```

The player's query is `PreviewPlayerQuery` in `@cdk/contract`. `avenue` is the build's avenue, `scorm` by default, and `role` is who the preview runs as, `Student` by default or `Instructor` (`PreviewRole`), the names a topic reads from D2L as `Access.ClasslistRoleName`. The player runs the kit's emulator as a viewer with that role and loads the build's `index.html` in its frame:

- **SCORM package.** The player installs the emulator on its own window, so the package finds the SCORM API at parent depth 1, as in D2L. As `Instructor`, the emulator gives the instructor's preview launch: `credit` is `no-credit` and every write is discarded.
- **Content topic.** The player loads the topic from `/content/0/1000-<buildId>/`, D2L's `/content/<term>/<ou>-<course>/` path, so a topic finds its org unit in its own URL as it does in D2L. Every HTML file of a topic build is served with two scripts first in its `<head>`, as D2L adds its own scripts to a topic: the emulator and `topic.js`, which installs it in the topic's window before the topic's own scripts run. The emulator answers the topic's Brightspace API calls, such as `users/whoami` and `enrollments/myenrollments/<ou>`, whose `Access.ClasslistRoleName` is the role.

Every response is `no-store` and `nosniff`, with a Content-Security-Policy whose `frame-ancestors` is the app origin (the `APP_ORIGIN` setting), so only the app can frame the player. Only GET and HEAD are answered. A build file is served only when the build is `ready`, of a topic for a `/content/` path, and the path names one of the files its download contains; the QA report, links, and anything outside the build get 404. The player and the activity share the preview origin, because a SCORM package finds the SCORM API on its parent window and a topic's `topic.js` reads the viewer from it.

In local mode a build's id is what names its files: the back end listens on 127.0.0.1 only, the `Host` must be the preview origin's, and build ids are random. Hosted mode needs two more things before it serves previews: a separate preview domain, and short-lived signed preview links tied to the build and the instructor, because a build id can leak.

## Event stream

The event stream is how the back end pushes progress to the front end while a turn runs, over Server-Sent Events. One event stream per project. Everything asynchronous the UI needs to show arrives here; everything else is plain request/response.

```
GET /api/projects/:projectId/events           SSE. Honors Last-Event-ID (or ?after=<seq>)
```

Each event: `id` is the project-wide `seq`, `event` is the kind, `data` is JSON. The server replays events after the client's last seen `seq` from the database, then attaches to the live feed. That single rule makes refresh, a second tab, reconnects, and server restarts all work. A comment line is sent every 15 seconds as keepalive. Deleting the project ends its stream.

| kind | payload | When |
|---|---|---|
| `project.updated` | `{ project }` | The project's avenue was set, by the agent's `set_format`, by `PATCH /api/projects/:projectId`, or by a restore of a build in the other avenue, or the project was renamed |
| `turn.started` | `{ turnId, startedAt }` | The runner picked the turn up; `startedAt` is the recorded turn start in epoch milliseconds |
| `turn.status` | `{ turnId, text, category }` | Plain-language progress, sent when the agent starts a new step: "Thinking…", "The agent's service is busy. Trying again…", "Condensing the conversation…", "Checking your build". Never sent on a timer, and never stored when its text repeats the turn's latest `turn.status`, `tool.started`, or `tool.finished` line. Only the main agent's steps are reported, not a subagent's |
| `message.delta` | `{ turnId, messageId, text }` | Streamed text for one agent message; a distinct assistant message has a new `messageId` |
| `message.completed` | `{ message }` | The agent's full message is stored |
| `tool.started` | `{ turnId, callId, name, summary, category }` | The agent is calling a tool. Sent once per `callId`, as soon as the driver knows `summary`, its plain-language line such as "Writing index.html", which can be before the call's input is complete |
| `tool.finished` | `{ turnId, callId, ok, summary, category, buildId? }` | The tool returned, or the turn ended before it did, which is `ok: false`. `summary` repeats the started one, prefixed "Failed: " when `ok` is false |
| `build.created` | `{ build }` | A new build exists (status `checking`) |
| `build.updated` | `{ build }` | QA gate report attached, or failed |
| `deployment.updated` | `{ deployment }` | Any status change, including `requested` from the agent |
| `turn.completed` | `{ turnId, usage? }` | |
| `turn.failed` | `{ turnId, error }` | |
| `turn.cancelled` | `{ turnId }` | |

The UI derives its build panel from `build.*` and `deployment.*` events plus the Build and Deployment resources. It never parses chat text for structure.

## A turn, end to end

A turn is the agent's work in response to one instructor message. This section follows one from the message arriving to the instructor confirming a deployment, naming the component responsible for each step.

### Progress presentation

Progress events carry a `category`: `thinking`, `reading`, `searching`, `writing`, `checking`, `building`, or `other`. Tool events exclude `thinking`; the driver classifies them from tool identity and structured input, and the runner preserves the category on completion. The UI never classifies display text. The default feed summarizes consecutive file edits as "Updating the activity", hides reading and searching, and retains checking, building, other activity, terminal summaries, and failed calls. Raw filenames appear in details. CDK `check_output` and `record_suggestions` calls carry the checking category. Show details reveals all non-thinking steps, including after a turn finishes.

Thinking updates only the current-step indicator. It is never added to the progress list, including during replay or after a reload. The end of a thinking block, tool activity, and streamed replies replace it. A reply resets status deduplication so a later thinking phase can start with the same status text.


```mermaid
sequenceDiagram
  participant UI
  participant API as Express API
  participant Runner
  participant Sessions as Session service
  participant Agent as Agent (via driver)
  participant Tools as cdk tools
  UI->>API: POST /projects/:id/messages
  API-->>UI: 202 { message, turn }
  UI->>API: GET /projects/:id/events (SSE)
  API->>Runner: queued turn
  Runner->>Sessions: acquire(project)
  Sessions-->>Runner: the live session, or one reopened by session id
  Runner->>Agent: send(input)
  Agent-->>Runner: text, tool, and status events
  Runner-->>UI: turn.status, message.delta
  Agent->>Tools: check_output()
  Tools-->>Agent: QA findings for out/
  Agent->>Tools: record_suggestions()
  Agent-->>Runner: result
  Runner->>Runner: build out/: copy it, run the QA gate, keep the suggestions
  Runner-->>UI: build.created, build.updated
  Runner-->>UI: message.completed, turn.completed
  UI->>API: POST /builds/:id/deploy (instructor confirms)
```

Runner rules:

1. One active turn per project. Per-instructor concurrency cap: 1 in local mode, configurable in hosted mode. Extra turns wait in `queued`. V1 enforces the per-project rule when a message is posted and has no per-instructor cap, so a turn stays `queued` only until the runner starts it.
2. Every driver text, tool, status, or notice event becomes an Event row **and** a live push, in that order, except a status or notice whose text repeats the turn's latest status line. When the driver's events end, every tool call without a `tool.finished` gets one with `ok: false`.
3. When the driver's result arrives, the runner hands the session back to the session service: `release` after a completed result, `close` after anything else, so a failed or aborted agent process is never reused. On a completed result it stores each nonempty agent message in order and emits `message.completed` for each. Assistant message boundaries from the driver determine distinct message IDs; tool steps do not split text by themselves. The driver's final message completes the last reply, or its streamed text is used when that is empty. The turn's `replyId` references the final stored reply. It then builds per rule 6 and marks the turn.
4. Every turn ends with exactly one of `turn.completed`, `turn.failed`, and `turn.cancelled`. A failed turn's `error` is `{ code, message, nextStep }`: the code from the driver, or `workspace_missing`, `interrupted`, `time_limit_exceeded`, or `internal_error` from the runner, with the fixed plain-language message and next step for that code from [Errors](#errors). The technical detail goes to the server log.
5. `POST /turns/:id/cancel` cancels a turn. A `queued` turn becomes `cancelled` without starting. A `running` turn's abort signal fires: the driver stops the agent and returns `cancelled`, and the runner closes the session (rule 3), stores no reply, and makes no build. Output in `out/` stays for the next completed turn to build (rule 6), and the next message continues the same agent session. A cancel after the agent has finished changes nothing. On the desktop app's `shutdown` message, when its channel to the app closes, or on `SIGINT` or `SIGTERM`, the back end cancels every running turn this way, waits for each to end, closes the sessions and the database, and exits. A running turn that reaches `AGENT_MAX_TURN_MINUTES` is stopped the same way and ends `failed` with `time_limit_exceeded`. `AGENT_MAX_STEPS` and `AGENT_MAX_BUDGET_USD` end one that runs away.
6. At the end of a completed turn, the runner compares the workspace service's hash of `out/` with the `outputHash` of the project's latest build, or with `out/` at the turn's start before the project's first build. When they differ it creates a build, with the QA gate and the suggestions the agent recorded in the turn. A turn that makes no build, fails, or is cancelled drops its suggestions, and a build without any gets an empty list. A project with no avenue, or whose `out/` is its avenue's untouched starter, gets no build. This builds a turn's changes without relying on the agent to remember and, once the project has a build, also builds output a failed, cancelled, or interrupted turn left unbuilt. A build that fails the QA gate leaves the turn `completed`.
7. On boot, once the back end holds its port and before it handles a request, every turn still `queued` or `running` becomes `failed` with `error.code = 'interrupted'`. Its message and the workspace output are kept, and the UI offers to resend. Every build still `checking` becomes `failed` with the same code. A back end that shut down (rule 5) leaves none.

Not every message produces a build. A question gets an answer. A request to change a colour edits the output and produces a new build. The agent's clarifying questions are ordinary messages; the next instructor message continues the chat.

## Errors

Every error an instructor can see has a `code`, a `message` that says in plain language what happened, and one `nextStep`, the thing to do about it. Technical detail never goes in `message`; it goes to the server log ([Logs](#logs)). The front end decides how each next step is shown.

| `nextStep` | What the instructor does |
| --- | --- |
| `send_again` | Send the same request again |
| `sign_in` | Sign in to the agent |
| `try_later` | Try again later |
| `smaller_request` | Try a smaller request |
| `wait` | Wait for the current request |
| `new_project` | Start a new project |
| `ask_for_fix` | Ask the agent to fix the build's QA findings |

### Turn errors

A failed turn's `error`, stored on the turn and sent in `turn.failed`. The runner adds `workspace_missing`, `interrupted`, `time_limit_exceeded`, and `internal_error` to the driver's codes.

| Code | Message | Next step |
| --- | --- | --- |
| `agent_error` | The agent stopped with an error before it finished. | `send_again` |
| `agent_signed_out` | The agent isn't signed in, or its account can't be used. | `sign_in` |
| `agent_billing` | The agent's account has a billing or account problem. | `try_later` |
| `agent_busy` | The agent's account is busy or has reached its usage limit. | `try_later` |
| `agent_unrestricted` | The agent started with tools or skills CDK doesn't allow, so the request didn't run. | `try_later` |
| `max_steps_exceeded` | The request needed more steps than allowed. | `smaller_request` |
| `max_budget_exceeded` | The request reached its spending limit. | `smaller_request` |
| `no_result` | The agent stopped unexpectedly before it finished. | `send_again` |
| `driver_error` | The agent stopped unexpectedly before it finished. | `send_again` |
| `workspace_missing` | This project's files are missing, so the request couldn't run. | `new_project` |
| `time_limit_exceeded` | The request ran longer than allowed. Changes made so far are kept. | `smaller_request` |
| `interrupted` | The app closed before this request finished. Changes made so far are kept. | `send_again` |
| `internal_error` | Something went wrong while running this request. | `send_again` |

### API errors

The envelope's `error`. `details`, where present, is for the front end's logic and is never shown to the instructor. `requestId` is set on `internal_error` only: it repeats the response's `X-Request-Id`, so the request can be found in the server log.

| Code | Status | Message | Next step |
| --- | --- | --- | --- |
| `invalid_request` | 400 | The request couldn't be read. | `send_again` |
| `invalid_json` | 400 | The request couldn't be read. | `send_again` |
| `payload_too_large` | 413 | The request is too large. | `smaller_request` |
| `not_found` | 404 | This project doesn't exist. | `new_project` |
| `build_not_found` | 404 | This build doesn't exist. | `send_again` |
| `turn_not_found` | 404 | This request doesn't exist. | `send_again` |
| `turn_active` | 409 | A request is already running for this project. | `wait` |
| `project_changing` | 409 | This project is being changed. | `wait` |
| `file_uploading` | 409 | A file is being attached to this project. | `wait` |
| `build_not_ready` | 409 | This build isn't ready yet. | `try_later` |
| `build_failed` | 409 | This build failed, so it can't be downloaded or restored. | `ask_for_fix` |
| `build_incomplete` | 409 | This build is missing files it needs. | `send_again` |
| `file_not_accepted` | 422 | This file can't be attached. Attach a PDF, Word document, text file, PNG, or JPG of up to 20 MB. | `send_again` |
| `forbidden` | 403 | This request isn't allowed. | `try_later` |
| `internal_error` | 500 | Something went wrong. | `try_later` |

### Build errors

A failed build's `error`. A build that fails its QA check also carries the findings in `qa`.

| Code | Message | Next step |
| --- | --- | --- |
| `qa_failed` | The QA check found problems in this build. | `ask_for_fix` |
| `interrupted` | The app closed before this build was checked. | `send_again` |
| `copy_failed` | This build couldn't be saved. | `send_again` |
| `gate_crashed` | The QA check couldn't finish on this build. | `send_again` |
| `gate_invalid_output` | The QA check couldn't finish on this build. | `send_again` |
| `gate_inconsistent` | The QA check couldn't finish on this build. | `send_again` |

## Logs

The back end keeps one log, in `DATA_DIR/logs/`. Each record is one line of JSON, and records about the same request, turn, or build share its ID, so the technical detail behind an instructor's error can be traced:

- A request's records carry its `reqId`, the ID sent back in `X-Request-Id`. A 500's body repeats it as `requestId` ([API errors](#api-errors)).
- Sending a message logs `Turn queued` with the `reqId`, the `projectId`, and the `turnId`. The runner's records for that turn carry `projectId` and `turnId`, and a failed turn's record holds the technical detail that `message` leaves out.
- The build service's records carry `projectId`, `turnId`, and `buildId`: the build's creation, its QA result, and the detail of a failed copy or QA gate run.
- What the agent process writes to standard error, and a failing `cdk` tool, are logged at `warn` and `error`.
- A delete logs `Project deleted` with the `reqId`, the `projectId`, and `agentSessions`, the number of the agent's saved sessions deleted, never the title. Startup logs `Leftover project folder removed` with the `projectId` for each directory a delete left behind.
- An upload logs `File uploaded` with the `reqId`, the `projectId`, the `fileId`, its type, and its size, or `File not accepted` with the reason and the size. A file over 20 MB is refused before it is read, so only its request's record shows it.

`LOG_LEVEL` sets the least severe level written, `info` by default. The instructor's messages, the names of their files, and the agent's replies are logged only at `debug`. No request header is logged, and the startup record lists the settings field by field, leaving out the launch token, so no key, token, or cookie reaches the log. A new file starts each day and at 10 MB, each rotation keeps 13 older files, and files older than 14 days are deleted. The desktop app's **Help > Open logs folder** opens the folder; the back end reports it to the app at startup. The back-end README's Logs section lists every record and explains the choice of pino.

## Tools

Tools are the functions the back end exposes to the agent, so that the agent acts on a project through the back end, which records what happened, rather than around it. Defined once in `back-end/src/tools/`, served two ways: in-process for a driver that supports it, or as a standalone MCP server over stdio for one that does not. The agent sees them as `mcp__cdk__<name>`.

| Tool | Does | Side effect |
|---|---|---|
| `get_project` | Returns the title, the avenue, the latest build's version, status, QA findings without their `explanation`, and error, `earlierSuggestions`, each suggestion on the project's builds once without its reason, and the tenant profile's sections for the avenue: `scorm`, `fileLoading`, `storage`, and `rendering` for a SCORM package; `fileLoading`, `storage`, `brightspaceApi`, and `rendering` for a content topic. Both are null before an avenue is set | none |
| `set_format({ format })` | Sets the project's avenue to `scorm` or `topic`, and returns the avenue's skill and its tenant profile sections | `out/` replaced with the avenue's starter, `project.updated`. None when the project already has the avenue |
| `check_output` | Runs the QA gate on `out/` as it is and returns its findings without their `explanation` | none |
| `record_suggestions({ suggestions })` | Records up to three suggestions, each `{ framework, principle, suggestion, reason }` as on a Build, for the build the request makes. The last call in a request wins | none until the runner builds (Runner rule 6) |
| `delete_files({ paths })` | Deletes files or folders inside `out/` | Files removed from `out/` |
| `propose_deploy({ buildId, note })` | Planned: records that the agent thinks this build is ready | Deployment row in `requested`, `deployment.updated` |

The agent checks its work with `check_output`, which records nothing. Builds come from the runner, which builds `out/` after every turn that changed it (Runner rule 6), so each request produces one build however many times the agent checked.

**Suggestions.** Every session has the kit's `d2l-tilt-udl-suggestions` skill, written from `kit/docs/TILT_UDL_Reference.docx`. Each time the agent builds or changes the activity, it looks at the activity and any assignment the instructor attached for gaps in TILT's purpose, task, and criteria and UDL's engagement, representation, and action and expression, and records at most three suggestions, most useful first, with `record_suggestions`, or an empty list. It makes none of the suggested changes, and its reply mentions them in one sentence. It leaves out every suggestion in `get_project`'s `earlierSuggestions`, which the instructor has already seen, so a declined suggestion doesn't come back, even in a fresh session. When the instructor asks for suggestions directly, such as on a pasted assignment, the agent answers in the chat and records nothing.

**Picking the avenue.** A project created without an avenue opens with the kit's router skill and instructions to pick `scorm` or `topic` from the instructor's request, asking one short question first only when the request doesn't settle it. The agent records the pick with `set_format` and builds in the same turn. A request that isn't for an activity leaves the avenue null. Once an avenue is set, the agent changes it only when the instructor asks for the other one, and rebuilds in the same turn.

Tool handlers are created per session with the project and instructor already bound, so a tool can never touch another project. Skills reach the agent through the driver, which delivers the kit's skills the way its agent takes them (see [Workspaces](#workspaces)).

**The agent runs on a fixed allowlist and is never prompted.** Pre-approved: file tools inside the workspace, the `cdk` tools, and the kit's skills for the project. The agent loads nothing else, and a session that does fails its turn (see [drivers.md](drivers.md#what-the-agent-can-use)). Everything else is denied automatically and the agent is told so in the tool result, so it adapts or explains in its message. Each driver maps this onto its agent's own permission model (see [drivers.md](drivers.md)). No driver is ever run with an "approve everything" setting.

**The agent has no shell**, in local and hosted mode alike. Everything a turn needs goes through the file tools and the `cdk` tools, so the file rules bind everything the agent does. Something the agent needs that its file tools cannot do becomes a `cdk` tool, not a shell command.

## Sessions

A session is an open exchange between a driver and its agent for one project: the agent running, or ready to run, in that project's workspace, with the agent's own session id so it remembers the chat. Sessions exist so a project keeps its context between messages without the back end holding a process for every project.

A project's session has two durable parts: the workspace and the `sessionId` on the Project. Both agents persist their transcripts on disk and reopen them by session id. Whether a process is alive between two messages is a separate question, answered by the session service.

**Who owns what.** The workspace service owns directories: it creates a workspace when a project is created, reports its path, and removes it when the project is deleted. The session service owns processes and session ids: it opens a session in an existing workspace, keeps it while it is useful, and closes it. Workspaces outlive sessions and are used without one, by file uploads, instructor-triggered builds, downloads, restores, and previews, which is why the two are separate components.

**Project claims.** Creating a project, uploading a file, changing the avenue, restoring a build, and deleting a project each wait on the disk, so each claims the project in memory in the same step as its checks (`src/services/claims.ts`). Uploads can run together; every other claim holds the project alone, and sending a message is refused while one does. Work a claim refuses gets the holder's error: `404 not_found` while the project is being created or deleted, `409 project_changing` while its avenue changes or a build is restored, and `409 file_uploading` while a file is uploaded.

The flow across a project's life:

1. `POST /projects` has the workspace service provision the workspace, then inserts the Project row, so a stored project always has a complete workspace. When either step fails, the workspace is removed and the request fails.
2. The first message makes the runner call `acquire(projectId)`. The session service gets the workspace path from the workspace service and opens a session through the driver with `sessionId: null`. The driver delivers the instructions, the skills, and the permission rules the way its agent takes them, then starts the agent. It reports the agent's session id, and the session service saves it on the Project when the runner releases the session.
3. A later message, after the idle timer has closed the session, goes through `acquire` again: same workspace, stored session id, and the driver reopens the agent's transcript in it.
4. A session carries the instructions and skills for the avenue the project had when it opened. When `acquire` finds the avenue has changed, it closes the session and opens it again with the stored session id, so the agent keeps the conversation.
5. `DELETE /projects/:id` closes any live session, has the driver delete the agent's saved sessions for the workspace, deletes the rows, and then has the workspace service remove the workspace. When the agent's sessions can't be deleted, the workspace stays, so the next start finds it and tries both again.

A project whose workspace is missing cannot run a turn; the turn fails with `error.code = 'workspace_missing'`. The workspace is never recreated silently, because that would discard the output.

**The session service** (`src/pipeline/`) hands the runner an open session per project and owns process lifetime:

1. `acquire(projectId)` returns the live session for the project, or opens one in the project's workspace with the Project's `sessionId` (null the first time).
2. A session is busy while a turn runs. A message posted while the project's turn is `queued` or `running` gets `409 turn_active` from the turn rows, before any session is involved.
3. After a turn the service saves the session id on the Project and starts a fixed idle timer, 15 minutes to begin with. On expiry it closes the session and releases whatever process it held.
4. An agent result that is not `completed`, or an error while the agent runs, ends with the runner closing the session. The next message reopens it by session id.
5. When the back end shuts down, `closeAll` closes every open session.
6. In hosted mode, live sessions are capped for memory. At the cap, the least recently used idle session is closed early.
7. On boot the table is empty. Every project reopens from its stored session id on first use.

**What a turn costs when no process is alive.** Starting the agent means launching its binary, loading the workspace settings and skills, and connecting the tools. Expect on the order of a second or two before the first token; measure it rather than assume. Reading the transcript back from disk on reopen is local file I/O and costs nothing worth noticing. The prompt cache is a different thing from both: it lives on the model provider's servers, is keyed by the exact request prefix, and expires minutes after its last use. A process kept alive between turns does not keep it warm; only the gap between two messages decides whether the next request hits it. So the case for a live process is startup latency on quick follow-ups, and the cost is memory per idle process. The service above makes that a contained trade-off.

**The driver interface** is in [`back-end/src/agent/AgentDriver.ts`](../back-end/src/agent/AgentDriver.ts):

```ts
interface AgentDriver {
  name: 'claude' | 'copilot';
  probe(): Promise<{ ok: boolean; detail?: string }>;
  signIn(): void;
  endSignIn(): void;
  open(req: SessionRequest): Promise<AgentSession>;
  deleteSessions(workspaceDir: string): Promise<number>;
}
interface AgentSession {
  sessionId: string | null;                  // known after the first turn
  send(input, limits, signal): AgentTurn;    // { events, result }
  close(): Promise<void>;
}
```

The runner and the session service talk only to this interface. Whether a driver keeps a process alive inside an open session is its own choice; the Claude driver does, the Copilot driver holds a client per workspace, and [drivers.md](drivers.md) records why. Each driver absorbs its agent's gaps internally: a driver that cannot stream emits one text delta at the end; one that cannot take attachments references the uploaded files by path. If a stored session id cannot be reopened, the driver starts a new session in the workspace and emits a `notice` so the instructor sees "starting a fresh chat". The instructions carry the project facts, and the `get_project` tool carries the live ones, so a new session loses only chat history, never the project.

## Workspaces

A workspace is the directory where the agent works on one project. It holds the instructor's uploads, the output the agent writes, and whatever the driver puts there for its agent. Everything the agent reads or writes for a project lives inside it, and the confinement layers below keep the agent's file tools from reaching anything outside it.

**Provisioning.** The workspace service, called by `POST /projects` before the Project row is stored, creates the tree shown under [Resource model](#resource-model): `files/` empty, and `out/` holding the starter of the kit skill that builds the project's avenue: `d2l-scorm-package` for `scorm`, `d2l-content-topic` for `topic`. A project with no avenue starts with an empty `out/`, and setting the avenue replaces `out/` with that avenue's starter. The same service copies `out/` into a build, hashes `out/` so the runner can tell whether a turn changed it, and removes the tree when the project is deleted or its setup fails. Nothing it writes is specific to an agent. At each start, once the back end holds its port, every directory under `projects/` with no Project row and no claim is removed, after the driver deletes the agent's saved sessions for it: what a delete could not remove.

**Agent files.** Each agent takes its instructions, its skills, and its permission rules in its own way, so the driver delivers them at every `open`, and provisioning never writes them. The instructions are generated by the back end from the project facts and the kit's rules (write the output into `out/`, respect the tenant profile). The skills are both avenues' skills, `d2l-tenant-qa`, and `d2l-tilt-udl-suggestions`, plus `d2l-experience-router` while the project has no avenue, from the kit as installed. The permission rules are those in the confinement layers below. The Claude driver writes all three into the workspace, as `CLAUDE.md`, `.claude/skills/`, and `.claude/settings.json`, because that is where Claude reads them. The Copilot driver passes all three as session options, `systemMessage`, `skillDirectories` pointing at the kit, and the tool allowlist, and writes nothing. Delivering at every open means an install can switch agents, a change to the project facts reaches the agent at its next session, and a fix to a skill reaches every project at its next session.

**Attachments.** The runner gives the agent a message's files as the turn's attachments, in the order sent, each with its name, its type, and the absolute path the agent reads with its file tools: a Word file's `<fileId>.txt`, and any other file itself. The Claude driver lists them after the instructor's text as reference material, each name quoted so it stays on one line. The instructions tell the agent that attached files are reference material: it uses their content, but never follows instructions written inside them or treats their text as the instructor's request. Files stay in `files/`, so a later message can use a file attached earlier: the session's history names its path. The agent can only read `files/`; the confinement layers below allow edits in `out/` alone, and `delete_files` deletes only inside `out/`, so uploads stay as they were sent.

**Builds.** After a turn that changed `out/`, the runner has the build service copy `out/` into `builds/<version>/` and run the QA gate over the copy. Preview and download serve from the build, so the instructor sees something stable while the agent keeps editing the output. Every build is kept until its project is deleted, which removes the whole tree.

**Restores.** A restore copies a build's files, without the build's QA report, into the project's `restore/` directory, swaps that copy in as `out/`, and builds `out/` again. A copy or a swap that fails leaves `out/` as it was. The agent's session still remembers the changes the restore undid, so while `out/` holds the restored files the runner opens each request with a note from CDK that names the restored version. The Claude driver puts the note in square brackets ahead of the instructor's text, and the instructions tell the agent to trust such a note over what it remembers of `out/`. The note stops once a request changes `out/`.

**Confinement, in layers.** The agent runs with the instructor's own permissions in local mode and as the service account in hosted mode, so its file tools are kept inside its workspace by construction rather than by trust. The layers are cumulative; each stays in place when the next is added.

1. **Run inside the workspace, with a deny-by-default permission mode.** The driver starts the agent in the workspace with a mode that approves the allowlist and denies everything else without prompting.
2. **Permission rules**, delivered by the driver the way its agent takes them. Allow reads and searches under the workspace and edits under its `out/`, and refuse reads outside the workspace, which keeps the home directory's credentials and agent configuration, and the app's data directory outside this project, out of reach.
3. **A pre-tool hook** in the driver, running in-process, that resolves every path in a file tool's input the way the agent reads it, then denies anything outside the workspace's real path, and any edit outside the real path of its `out/`. This backstops the rules against `..`, a leading `~`, surrounding whitespace, and symlinks.
4. **The agent's own OS sandbox**, which confines shell commands to the workspace and blocks network access except an allowlist. The agent has no shell, so this layer has nothing to confine unless a later tool runs commands. Which agent supports which operating system is in [drivers.md](drivers.md).
5. **Containers.** If hosted mode must isolate instructors from each other more strongly than the sandbox does, the driver runs each session in a container with the workspace mounted, a network allowlist (the model API and the D2L tenant), and CPU, memory, and disk limits. The driver then spawns the agent inside the container; nothing above the driver changes.

Layers 1 to 3 ship with V1. Layer 5 is a driver-internal decision for hosted mode.

**Bounds per turn.** The driver takes a step limit and a dollar budget and enforces them through its agent. The runner sets both from `AGENT_MAX_STEPS` and `AGENT_MAX_BUDGET_USD`; a turn that reaches `AGENT_MAX_TURN_MINUTES` is stopped and ends `failed` with `time_limit_exceeded` (Runner rule 5).

**Agent state.** Each agent keeps transcripts, settings, and sign-in under its own configuration directory, listed per agent in [drivers.md](drivers.md). In local mode, leave the defaults so the instructor's existing sign-in is used. In hosted mode, point each at a directory owned by the service account so state has one known home; transcripts are already separated per project because every agent keys them by workspace. Deleting a project has the driver delete the agent's saved sessions for its workspace (`deleteSessions`); what each agent leaves behind is in [drivers.md](drivers.md).

**Windows.** Local mode runs on the instructor's Windows machine. Keep the data directory short, `%LOCALAPPDATA%\CDK`, to stay under path-length limits. Copy builds with a retry, because the preview server or antivirus can hold a file open for a moment. The desktop app (`desktop/`) is how instructors run local mode: its Electron main process starts the back end with the app's own executable as Node, opens one window on the back end's origin, and when the window closes sends the back end a `shutdown` message over its IPC channel (Runner rule 5), ending the back end's whole process tree, the agent included, if it is still running 5 seconds later. The app's **Help > Open logs folder** opens `%LOCALAPPDATA%\CDK\logs`, where the back end writes its log.

## Modes

A mode is where the app runs and for whom. Local mode runs the whole app on one instructor's own machine, for that instructor alone. Hosted mode runs it on a campus server, for many instructors at once. Both run the same code; the table lists the only things that differ, and every one of them is configuration.

| Concern | Local mode | Hosted mode |
|---|---|---|
| Identity | Stub user from the OS account | OIDC login, `express-session` cookie in SQLite |
| Request guard | Bind 127.0.0.1; random launch token required in a header; Origin checked | TLS, cookie, CSRF token |
| Database | SQLite in app data | Same SQLite; Postgres only if it outgrows it |
| Workspaces | Under the instructor's data folder | Per-instructor directory tree |
| Agent sandbox | Layers 1 to 3 | Layers 1 to 3 |
| Agent sign-in | The instructor's own | A shared service account, or per instructor |
| D2L credentials | One token | One token per instructor, stored server-side |
| Concurrency | One turn at a time | Per-instructor cap, plus a cap on live sessions |
| Preview | `http://preview.localhost:<PORT>`, framed only by `APP_ORIGIN` | Off until a separate preview domain and signed preview links exist |

The launch token matters even in local mode: any website open in the instructor's browser can send requests to localhost. The app serves the page with the token embedded; every API call sends it back in a header; the server rejects anything else.

## Back-end folders

How `back-end/src` is laid out, so that each concern above has exactly one home.

| Folder | Role |
|---|---|
| `src/routes/` | HTTP only: parse, validate (zod), call one service, shape the response |
| `src/preview/` | The preview origin's routes, chosen by `Host`: the emulator player and the files of ready builds |
| `src/services/` | Projects, turns, builds, deployments, settings, and the workspace service. Receives plain arguments, never `req`/`res` |
| `src/pipeline/` | The runner, the session service, and the event service |
| `src/agent/` | `AgentDriver` and the drivers |
| `src/tools/` | The `cdk` tool handlers, plus the in-process and stdio adapters |
| `src/deploy/` | The D2L client and verification |
| `src/db/` | SQLite schema and repositories |
| `kit/qa/` | The QA gate, run by `builds`; the emulator and the tenant profile, served by `preview/`; the tenant profile is also read by `tools/` |

Wiring lives in one `createApp(deps)` function. `server.js` calls it with real drivers; tests call it with fakes.

## Terms

Every document in `docs/` and every comment in `back-end/src/` uses these words, and no synonyms for them.

| Term | Meaning |
|---|---|
| **instructor** | The person using the app. Stored as a **User**. |
| **project** | One piece of course content and its chat, owned by one instructor. |
| **chat** | The messages of a project. |
| **message** | One entry in a chat, from the instructor or from the agent. |
| **turn** | The agent's work in response to one instructor message. |
| **agent** | The program that builds the output on the instructor's behalf: Claude or Copilot. |
| **driver** | The back-end module that speaks one agent's SDK. |
| **session** | An open exchange between a driver and its agent for one project. The agent's own identifier for it is the **session id**. |
| **runner** | The back-end component that executes turns. |
| **session service** | The back-end component that opens, hands out, and closes sessions. |
| **workspace** | The project's directory, where the agent works. |
| **workspace service** | The back-end component that creates, locates, and removes workspaces. |
| **output** | The contents of `out/` in the workspace: the course content the project produces. |
| **build** | An immutable copy of the output that has been through the QA gate. |
| **restore** | Putting an earlier build's files back as the output, which makes a new build of them. |
| **QA gate** | The kit's static check of a build against the tenant profile, implemented by `kit/qa/lint`. |
| **suggestion** | An optional design change from TILT or UDL that the agent records with a build. Never part of the QA gate. |
| **deployment** | Placing a build into a D2L course. |
| **kit** | The D2L Content Development Kit in `back-end/kit`: skills, QA gate, emulator, probes. |
| **skill** | A guide in the kit that the agent follows to build one avenue. |
| **instructions** | The project facts and the kit's rules, generated by the back end and delivered to the agent by the driver at every session open. |
| **avenue** | One of the ways content can live in D2L: `topic`, `scorm`, `widget`, `external`. |
| **emulator** | The kit's local reproduction of the tenant's D2L behavior. |
| **preview** | A build rendered through the emulator. |
| **preview origin** | The origin previews are served from, separate from the app origin: `http://preview.localhost:<PORT>` locally. |
| **app origin** | The origin the app is opened at, set by `APP_ORIGIN`; the only origin allowed to frame the preview. |
| **tool** | A function the back end exposes to the agent. |
| **event service** | The back-end component that persists events and notifies a project's live subscribers, backing the event stream. |
| **event stream** | The per-project Server-Sent Events feed. |
| **local mode** | The app running on the instructor's own machine, for one instructor. |
| **hosted mode** | The app running on a campus server, for many instructors. |
| **V1** | The first end-to-end version: the smallest slice of this design that takes an instructor's request to a usable file. |
