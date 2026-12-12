# front-end

The front end is the React app the instructor uses: My projects, the chat, the build panel with QA findings and suggestions, the preview, and the Add to D2L guide. It shows what the back end returns and runs no checks itself. This README covers running it, how its screens behave, the stub back end, and its tests. The API it calls is in [docs/architecture.md](../docs/architecture.md), and installing the repository is in the [root README](../README.md#for-developers-run-test-and-release-cdk).

## Run the front end

**With the stub.** The stub (`stub/server.ts`) is a small fake back end with scripted replies, a saved SCORM starter, and previews through the kit's emulator. It needs no Claude account. In `front-end/`, in two terminals:

```powershell
npm run stub
```

```powershell
npm run dev:stub
```

Open http://127.0.0.1:5173, name a project, and send a request. After the reply, send a change to make version 2. The stub's download is its saved SCORM starter. Its projects are kept in memory and are gone when it restarts.

**With the real back end.** Start the back end ([its README](../back-end/README.md#run-the-back-end)), then in `front-end/`:

```powershell
npm run dev
```

The dev server proxies `/api` to the back end at `http://127.0.0.1:3000`, or to `API_TARGET` when set.

**Previews.** Ready builds are previewed on a separate preview origin (see [Preview origin](../docs/architecture.md#preview-origin)):

| How the app runs | Preview origin | Set by |
|---|---|---|
| `npm run dev` | `http://preview.localhost:3000` | `VITE_PREVIEW_ORIGIN` in `.env.development` |
| `npm run dev:stub` | `http://127.0.0.1:3002`, the stub's preview server | `VITE_PREVIEW_ORIGIN` in `.env.stub`, which also sets `API_TARGET` to the stub on port 3001 |
| A build from `npm run build`, served by the back end (`APP_DIR`), as in the desktop app | `http://preview.localhost` on the app's own port | nothing: the app derives it |

## How the screens behave

### My projects

- The home page, `/`, lists the instructor's projects from `GET /api/projects`, most recently used first, each with its title, format, latest version and its status, and when it was last used. One request loads the whole list.
- With no projects, home opens Create an activity. My projects is reachable from every project, and New project opens `/?new=1`.
- Creating a project replaces the URL with the project's own, `/?project=<projectId>`, so a reload reopens it. Coming home shows the list whenever projects exist.
- A failed list request shows an error and a retry button, not an empty page.
- Each project has a Delete button that asks to confirm. Focus starts on Cancel, Esc cancels and returns focus to the Delete button, and after a delete focus moves to the My projects heading. If a request is running, the dialog says to stop it first, and nothing is deleted.

### A project

- Opening a project loads its details, then its chat, versions, preview, and any running request from the message history and the event stream. A reload restores all of them.
- The app reads every page of `GET /api/projects/:projectId/messages` and merges messages by ID.
- Drafts are kept in the browser session, separately for each project, so a draft never appears in another project.
- The title can be renamed in place.

### The chat

- Instructor and agent messages stay in order. Each agent message in a request has its own bubble, including text before and after tool calls.
- An agent message shows its markdown as formatted text. A link shows as its words and address, and HTML shows as text.
- Send is disabled while a request runs, but the message box stays editable, so the next request can be drafted. A failed send keeps the draft.
- Live progress and the working indicator are in the build panel. The progress feed's last line says how the request ended.
- The progress feed follows the newest line and pauses when scrolled up. Jump to latest appears once the feed is about two lines above the newest line, and it or a new request resumes following.

### The build panel and preview

- The build panel shows the newest version. The preview shows the newest ready version, so while a version is being checked, or if it failed, the previous ready version stays in the preview with its version label.
- Once a project has two versions, a Version menu lists them newest first. Choosing an earlier version shows its QA findings, suggestions and download in the build panel, with Back to latest. A ready earlier version has its own preview; one that failed QA has no preview or download. A new version, or a restore, shows the latest again. Browsing keeps the conversation and the draft, and a request always changes the latest version.
- Restore this version asks first, then saves that version's files as a new version and gives the project that version's format. It is unavailable while a request runs or the format is changing, and sending is unavailable while it runs. A restore that fails keeps the version that was shown and gives the error with its next step.
- Restart preview reloads the emulator with a fresh attempt.
- QA findings are listed one per rule, the ones that need a fix first. Each says "Needs a fix" or "Worth a look", gives the finding's plain-language explanation, and has a Details toggle with its technical text.
- On a wide window the chat and the build panel sit side by side with the preview below. On a narrow window the three stack.

### Changing the format

An open project's Format menu changes its format between requests. Before a format is set, it also offers Let CDK choose. Changing a format that is already set asks first, because changes made since the latest version are lost, then drafts a request to rebuild in the new format. Until that rebuild, the build card says which format its version is in. Send is disabled while the change saves.

### Errors and next steps

- Every error carries a `NextStep` from `@cdk/contract`: `send_again`, `sign_in`, `try_later`, `smaller_request`, `wait`, `new_project`, or `ask_for_fix`. The meaning of each is in [Errors](../docs/architecture.md#errors).
- The app checks the shape of each error it receives and acts on its `nextStep` alone, never on its code.
- Ask for a fix drafts a follow-up in the message box and keeps any draft already there.
- `sign_in` shows **Sign in to Claude**, which starts the agent's sign-in in the browser.

### The Add to D2L guide

Downloading a ready version opens instructions for adding it to D2L, and the Add to D2L instructions button next to the download reopens them. A SCORM package and a content topic each get their own steps.

- The guide is a labelled native dialog. Close and Esc close it, Tab and Shift+Tab wrap inside it, and focus returns to the control that opened it.
- Its numbered steps cover uploading, grading, visibility, and testing with a real enrolled test student.
- Save instructions as text downloads the same steps as `deploy.txt`.
- The desktop app opens the guide's links, and no other pop-up, in the system browser.

The steps come from the kit's `skills/d2l-scorm-package/SKILL.md` ("Getting it into D2L" and "Verifying it actually works"), which holds SCSU's measured upload path and the difference between the instructor's preview and real gradebook results, and from these pages:

- [D2L: import and manage SCORM](https://community.d2l.com/brightspace/kb/articles/4971-import-and-manage-scorm)
- [D2L: hide content topics, modules and downloads](https://community.d2l.com/brightspace/kb/articles/3382-hide-content-topics-modules-and-downloads)
- [D2L: student-experience testing](https://community.d2l.com/brightspace/kb/articles/35011)
- [SCSU Academic Technologies](https://www.stcloudstate.edu/ITS/services/academic/default.aspx), for the campus D2L sign-in address

Not yet checked, because it needs someone with access to the SCSU sandbox:

- Someone outside the team follows the steps in the sandbox.
- A real enrolled test student completes an uploaded version, and the instructor checks its score, a repeated attempt, and reopening it.
- The packaged app opens the guide's links in the system browser.

## The stub's scenarios

A marker in the message picks a scenario. Markers the stub shares with the back end's [scripted agent](../back-end/README.md#the-scripted-agent), `[qa-fail]`, `[turn-fail]`, `[signed-out]`, `[long-step]`, and `[cancelled]`, behave the same in both, so a browser test runs against either.

Started with `STUB_VERSION_HISTORY=1` (in PowerShell, `$env:STUB_VERSION_HISTORY='1'; npm run stub`), the stub also has a project named Version history example with three versions, the middle one failing QA. Every version's download is the stub's saved package.

| Marker | What happens |
|---|---|
| none | A passing build. A later message makes the next version |
| `[qa-fail]` | A build that fails the QA check; an ordinary follow-up makes the next, ready version |
| `[turn-fail]` | The request fails; an ordinary follow-up continues the same project |
| `[signed-out]` | Fails with `agent_signed_out` and signs the stub's agent out for this browser, so a reload shows the sign-in notice with Send disabled. **Sign in to Claude** signs it back in, and returning to the window or pressing **Check again** clears the notice |
| `[cancelled]` | The request is cancelled |
| `[long-step]` | A 20-second pause, for checking the timer, reload, and drafts |
| `[long-feed]` | 60 progress lines, for checking scrolling |
| `[multi-message]` | Two agent messages around a tool call, kept after reload and reopening |
| `[meaningful-progress]` | Progress lines with details, for checking they survive a reload |
| `[drop]` | The event stream drops, and the feed says it is reconnecting |
| `[drop-lost]` | The event stream is lost, and the feed says so until a reload |
| `[send_again]`, `[try_later]`, and each other next step | The request fails with that next step |
| "with design suggestions" | The build records two design suggestions |
| `[markdown]` | The reply uses markdown: a heading, bold text, a list, code and a link |

## Tests

| Script | What it runs |
|---|---|
| `npm test` | Component and unit tests with Vitest |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run test:e2e` | Browser tests in `e2e/` against the stub, in Chromium and Firefox |
| `npm run test:e2e:real` | Browser tests in `e2e-real/` against the real back end with the scripted agent, in Chromium. It starts both servers itself, on ports 3010 and 5180, clear of the stub and the dev server |

Install the browsers once with `npx playwright install chromium firefox`.

The browser tests cover follow-ups on ready and failed builds, message order, reload, reopening with empty session storage, preview replacement and restart, keeping the last ready preview, narrow layouts, focus, the project list, choosing and restoring an earlier version, deleting a project, and an axe scan of every state ([docs/accessibility.md](../docs/accessibility.md)). Against the real back end they cover a passing build and its download, a QA failure, a failed request, a follow-up's version 2, restoring an earlier version, and deleting a project. The desktop app's smoke tests close, reopen, and continue a project in the packaged app.

**Manual keyboard and screen-reader check.** Send `[long-step]` and confirm that focus returns to the message box and that Send is disabled with an explanation. Draft a follow-up, reload, and confirm it stays. Confirm that timer ticks are silent, progress updates are announced, and the finished reply is announced once. Tab through the chat, the message box, the build panel, the download, the preview, Restart preview, and the activity's controls. At wide and narrow widths, check that focus is visible and the page never scrolls sideways.
