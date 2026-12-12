# Front end

The browser app provides a project conversation, build versions and QA findings, and a local activity preview. Checks run in the back end.

## Local preview

Requires Node 20.19+, Node 22.13+, or Node 24+. Install dependencies with `npm install` at the repository root, then run these commands in `front-end/`, in separate terminals:

```
npm run stub
npm run dev:stub
```

Open http://127.0.0.1:5173. Name your project and send a request. After the reply, send a change to produce version 2. The stub uses scripted replies and the saved SCORM starter activity; its preview runs through the kit's D2L emulator. The stub download is the saved SCORM starter fixture.

A project can be reopened at `/?project=<projectId>`. Reload restores its history, builds and any running turn. Drafts stay in the current browser session, separately for each project. Stub projects live in memory and disappear when the stub server restarts.

## Project list (F16)

The home URL `/` loads the instructor's projects through B30's `GET /api/projects`. Saved projects appear in the server's most-recently-used order, with title, format, latest build status/version, and the last-used date and time. The list uses B30's complete response without an additional request per row.

If there are no projects, home opens Create an activity. My projects is available from each workspace; New project opens `/?new=1` directly. Creating a project replaces that URL with its project URL, so reload can reopen it. Returning home always shows the list when projects exist, independently of browser-session storage. A failed list request displays an error and retry action rather than an empty workspace.

Opening a saved project fetches its metadata and uses the existing server history/event replay for its conversation, builds, preview, and any active request. Local drafts use project-specific session storage and do not appear in another project or a new project.

Automated coverage includes empty startup, list metadata and keyboard navigation, narrow layouts, axe checks, fresh browser sessions, follow-up builds on the real back end with its scripted agent, and a packaged Windows close/relaunch/continue test. Manual NVDA reading remains a separate check.

`npm run dev` proxies to the real back end at port 3000. The real back end and stub provide the message-history route; configure the separate preview origin for interactive build previews:

- `GET /api/projects/:id/messages` returns `{ items, nextCursor? }`, oldest first. Instructor messages include a `turn` with its status and plain-language error, when present. The app follows every page and merges messages by ID.
- F6 renders ready builds through the emulator on a separate preview origin. `VITE_PREVIEW_ORIGIN` sets it for the dev server (`.env.development`); stub mode uses port 3002. A build made with `npm run build` leaves it unset and uses `http://preview.localhost` on the app's own port, because the back end that serves the built app (`APP_DIR`) serves previews on that port too.

The history shape follows the shared contract: instructor `turn` contains `{ id, status, error }`.

## Conversation behavior

Live progress and the working indicator sit in the build panel. At turn end it collapses to a single outcome line. The instructor and agent messages stay in order. Distinct assistant messages within a turn have separate bubbles, including text before and after tool calls. Send stays disabled while the request runs, and the message box remains editable so the next request can be drafted. Failed sends retain the draft.

The build panel shows the newest build. The preview shows the newest ready build, so a checking or failed build keeps the previous ready preview and its version label. Restart reloads the emulator with a fresh attempt. The build card lists QA findings one entry per rule, the ones that need a fix first: "Needs a fix" or "Worth a look", the finding's plain-language explanation, and a Details toggle that holds its technical text. The desktop layout places chat and build side by side with preview below; narrow windows stack the three regions.

An open project's Format menu changes its format between requests. Before a format is set it also shows Let CDK choose. Changing a format that is set asks first, because work that isn't in a version yet is lost, then drafts a request to rebuild in the new format. Until that rebuild, the build card says which format its version is in. Send is disabled while the change saves.

## Stub scenarios

- `[multi-message]`: two distinct agent messages around a tool call, preserved after reload and reopening.
- `[qa-fail]`: failed QA build; an ordinary follow-up produces the next ready version.
- `[turn-fail]`: agent failure; an ordinary follow-up continues the same project.
- `[signed-out]`: fails with `agent_signed_out` and signs the stub agent out for that browser, so a reload shows the Design panel's sign-in notice with Send disabled. **Sign in to Claude** signs it back in, and coming back to the window or pressing **Check again** clears the notice.
- `[long-step]`: 20-second pause for checking the timer, reload and drafts.
- `[long-feed]`: 60 progress lines for checking scrolling. The feed follows at the bottom, pauses when scrolled up, and resumes with Jump to latest or a new turn.

## Validation

```
npm test
npm run lint
npm run typecheck
npx playwright install chromium firefox
npm run test:e2e
npm run test:e2e:real
```

`test:e2e` runs against the stub. `test:e2e:real` runs the main flows (a passing build and its download, a QA failure, a failed turn, and a follow-up's version 2) against the real back end with the scripted agent, so nothing is billed; it starts both servers itself, on ports 3010 and 5180, clear of the stub and the dev server.

Browser tests cover follow-ups on ready and failed builds, message order, reload, reopening with empty session storage, preview replacement and restart, retained ready previews, mobile stacking, focus and automated WCAG checks.

Manual keyboard and NVDA check: send `[long-step]`, confirm focus returns to the message box and Send is disabled with an explanation. Draft a follow-up, reload, and confirm it stays. Confirm timer ticks are silent, progress updates are announced, and the completed agent reply is announced once. Tab through Conversation, history, the message box, Build panel, download, Preview, Restart preview, and the activity controls. At desktop and narrow widths, verify visible focus and no horizontal page scrolling. NVDA verification remains manual.

## F11 recovery integration

Errors use the shared `NextStep` from `@cdk/contract`: `send_again`, `sign_in`, `try_later`, `smaller_request`, `wait`, `new_project`, and `ask_for_fix`. B24 supplies these on API, turn, history, and build errors. The UI validates incoming errors and does not infer actions from codes. Ask for a fix prepares a follow-up in the composer and preserves an existing draft.

The `sign_in` step shows a **Sign in to Claude** button that starts the agent's sign-in (F19). Manual NVDA verification remains outstanding.

Stub markers use each shared next-step identifier in brackets. `[qa-fail]` covers build recovery, `[cancelled]` covers cancellation, and `[drop-lost]` covers explicit reconnect.

## Add to D2L guide (F13)

A ready SCORM build's download opens the instructions without changing the download endpoint. The adjacent Add to D2L instructions button reopens them. The labelled native dialog supports Close and Escape, explicitly wraps Tab/Shift+Tab, and returns focus to its opener. Its ordered steps cover upload, grading, visibility, and testing with a real enrolled test student. The optional deploy.txt uses the same content as the dialog. Other output formats do not receive SCORM instructions.

Sources checked October 17, 2026:

- The kit's `skills/d2l-scorm-package/SKILL.md`, Getting it into D2L and Verifying it actually works, supplies the measured SCSU upload path and the distinction between instructor preview and actual gradebook verification.
- [D2L import and manage SCORM](https://community.d2l.com/brightspace/kb/articles/4971-import-and-manage-scorm)
- [D2L content visibility](https://community.d2l.com/brightspace/kb/articles/3382-hide-content-topics-modules-and-downloads)
- [D2L student-experience testing](https://community.d2l.com/brightspace/kb/articles/35011)
- [SCSU Academic Technologies](https://www.stcloudstate.edu/ITS/services/academic/default.aspx) confirms the campus sign-in destination.

The desktop window opens only these four guide destinations in the system browser; other popup destinations remain denied.

Acceptance still requiring a person with sandbox access:

- [ ] Someone outside the development team follows the steps in the SCSU sandbox.
- [ ] A real enrolled test student completes the uploaded build and the instructor verifies its score, repeat-attempt calculation, and reopen behavior.
- [ ] Keyboard/NVDA reading confirms the dialog title, ordered steps, links, and focus return.
- [ ] The packaged Windows app opens the guide links in the system browser.

The connected browser had no D2L session during implementation. Automated browser checks use the local scripted stub and do not establish sandbox/gradebook correctness.

## Version history (F26)

The Build panel shows a Version menu once two versions exist, newest first. Selecting a version shows its QA findings, suggestions, download and D2L guide. Ready earlier versions have their own preview; a failed earlier version has no preview or download. Back to latest returns to the newest version. New builds and successful restores select latest automatically. Browsing preserves the conversation and unsent draft; new requests always use the project's current output.

Restore this version asks for confirmation and calls B40's POST /api/builds/:buildId/restore. The backend saves a new checked version, preserving earlier versions, or returns the latest when the output already matches. Restoring an earlier format updates the project format. Restore is unavailable during a queued/running request or format change; sending and format changes are unavailable during restore. A failed restore keeps the selected version and shows the backend's error and next step.

For an immediately browsable three-version stub project, start the stub with STUB_VERSION_HISTORY=1 (PowerShell: `$env:STUB_VERSION_HISTORY='1'; npm run stub`), then open My projects and Version history example. The middle version fails QA. The stub uses its saved fixture ZIP for every version; real-backend coverage verifies restored file contents.

Automated coverage: Chromium and Firefox browse/restore/error/cancel/active-request flows and axe WCAG 2.2 A/AA scans; a scripted-agent real-backend test covers restored output, format changes, no-op restore and subsequent requests. The NVDA version-history check passed after fixing the confirmation warning's accessible description; see the [screen reader results](../docs/accessibility.md#version-history-screen-reader-check).
