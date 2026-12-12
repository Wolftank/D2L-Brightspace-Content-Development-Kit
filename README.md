# D2L Brightspace Content Development Kit (CDK)

CDK helps SCSU instructors make interactive activities for their D2L Brightspace courses, with no coding. You describe the activity you want in plain words. CDK builds it, checks it against SCSU's D2L rules and WCAG 2.2 AA, and gives you a preview and a file to add to your course.

CDK is a Windows app that runs on your own computer. It uses your Claude account to build each activity.

- **Instructors:** [install and use CDK](#for-instructors-install-and-use-cdk).
- **Developers:** [run, test and release CDK](#for-developers-run-test-and-release-cdk).
- **Everything else:** the [map of the docs](#map-of-the-docs).

## For instructors: install and use CDK

### Install CDK

1. Open the [Releases page](https://github.com/Wolftank/D2L-Brightspace-Content-Development-Kit/releases) and download `CDK-Setup-<version>.exe` from the latest release. You don't need a GitHub account.
2. Run the installer. It installs CDK for you alone, without admin rights, adds it to the Start menu and the desktop, and opens it.
3. After that, open CDK from the Start menu.

CDK isn't signed yet, so Windows may warn you before it runs:

- **Your browser** may say the file isn't commonly downloaded. Choose to keep it.
- **"Windows protected your PC"** (SmartScreen): select **More info**, then **Run anyway**.
- **Smart App Control** blocks unsigned apps and offers no way to run them. If it is on (Settings > Privacy & security > Windows Security > App & browser control), use a computer where it is off.

### Sign in to Claude

CDK uses the Claude sign-in on your computer. If Claude Code is already signed in there, there's nothing to do. Otherwise the Design panel shows **Sign in to Claude**, which opens the sign-in in your browser.

### Make an activity

1. Start a new project, give it a title, and describe the activity. You can attach a syllabus, an assignment, or images.
2. CDK replies in the chat and builds a version. The build panel shows the QA check's findings, any design suggestions, and a preview you can try as a student or as an instructor.
3. Ask for changes in the chat. Each change that edits the activity makes a new version.
4. Download a version and follow the **Add to D2L** guide in the app to upload it to your course.

My projects lists every project, so you can come back to one later.

### Where your projects are kept

Projects and their versions are stored on your computer, in `%LOCALAPPDATA%\CDK`. The CDK window's own browser data is in `%APPDATA%\CDK`.

### Updates

CDK updates itself from version 0.2.0 on. When it starts, it checks for a newer version and downloads it in the background. When the download finishes, it asks:

- **Restart now** stops any running request, keeping its changes so far, closes CDK, and installs the update. CDK opens again when it finishes, which can take several minutes.
- **Later** installs the update the next time you close CDK.

Updates keep your projects and need no admin rights. With no internet connection, CDK works as usual and checks again next time.

To update version 0.1.0, which can't update itself, download and run the newer installer. It closes CDK if it is open, keeps your projects, and opens CDK again.

### Uninstall CDK

Open Settings > Apps > Installed apps, select **CDK**, then **Uninstall**. The uninstaller asks whether to also delete your projects in `%LOCALAPPDATA%\CDK`. **No**, the default, keeps them.

### When something goes wrong

Choose **Help > Open logs folder** in CDK and send the team the newest `cdk.<date>.<n>.log` file. For a problem with updates, send the `desktop.<n>.log` file from the same folder. The logs hold no passwords, keys or tokens and, normally, none of your messages. [The back-end README](back-end/README.md#logs) says exactly what is logged.

## For developers: run, test and release CDK

### What you need

- Windows 10 or 11. The back end, the front end and the tests also run on Linux and macOS, but the app and its installer are Windows only.
- [Node.js](https://nodejs.org/) 24 or later, with npm.
- [Git](https://git-scm.com/).
- To run real requests: a Claude account. Sign in with Claude Code, or from the app.

If PowerShell refuses to run `npm` because running scripts is disabled, use `npm.cmd` in place of `npm` in every command below.

### Install

Clone the repository, then install every package from the repository root. npm workspaces install the back end, the front end, the desktop app and the shared contract from one lockfile.

```powershell
npm ci
```

### Run CDK in development

Pick one of three ways. Each uses two terminals and opens at http://127.0.0.1:5173.

**1. The front end with the stub back end.** The stub is a small fake back end with scripted replies. It needs no Claude account and keeps projects in memory only.

```powershell
cd front-end
npm run stub
```

```powershell
cd front-end
npm run dev:stub
```

**2. The real back end with the scripted agent.** The scripted agent replaces Claude with fixed turns. The real back end, QA gate and builds run, and nothing is billed.

```powershell
cd back-end
$env:AGENT_DRIVER = 'scripted'; npm start
```

```powershell
cd front-end
npm run dev
```

**3. The real back end with Claude.** The same, without `AGENT_DRIVER`. Requests run on your Claude account.

```powershell
cd back-end
npm start
```

```powershell
cd front-end
npm run dev
```

The back end stores its data in `%LOCALAPPDATA%\CDK`, the same folder as the installed app, so the two share projects. [The back-end README](back-end/README.md#settings) lists its settings, such as a different data folder or port, and the scripted agent's scenarios. [The front-end README](front-end/README.md) covers the stub's scenarios.

### Check your changes

From the repository root:

```powershell
npm test
npm run lint
npm run typecheck
```

`npm test` runs the unit and integration tests of the back end, the front end and the desktop app. The other suites:

| Suite | Command | Where |
|---|---|---|
| Browser tests against the stub | `npm run test:e2e` | `front-end/` |
| Browser tests against the real back end with the scripted agent | `npm run test:e2e:real` | `front-end/` |
| Smoke tests of the packaged app | `npm run test:e2e` | `desktop/`, after `npm run package` |
| Kit tests | `node qa/lint/lint.test.js`, `node qa/emulator.test.js`, `node builds/cdk/routing.test.js` | `back-end/kit/` |
| Live tests, which make real, billed Claude requests | `npm run test:live` | `back-end/` |

Before the first browser test run, install the browsers with `npx playwright install chromium firefox`. CI runs every suite except the live tests on each pull request. [AGENTS.md](AGENTS.md#test-conventions) explains which kind of test goes in which file.

### Build the installer

On Windows, from the repository root:

```powershell
npm run package
```

This builds every package, then writes the installer to `desktop/release/CDK-Setup-<version>.exe` and a runnable copy to `desktop/release/win-unpacked/CDK.exe`. The first run downloads Electron, so it needs internet access. It takes about a minute and a half.

CI also builds the installer for every pull request and every merge to `main`. To try one, open the run on GitHub's **Actions** tab and download `CDK-Setup-<version>-<commit>` from **Artifacts**. It is a zip that holds the installer. Downloading it needs a GitHub sign-in, and CI keeps it for 30 days.

### Publish a release

A release takes its version from `desktop/package.json`, and installed apps update to it the next time they start.

1. In a pull request, raise the version, then merge it:

   ```powershell
   npm version 0.2.1 --no-git-tag-version --workspace cdk-desktop
   ```

2. On GitHub, open **Actions**, select **CI**, then **Run workflow**. Keep the branch as `main` and select **Run workflow**.

CI runs every check on the latest commit on `main`, builds the installer, and publishes it as release `v<version>`, with notes listing the pull requests merged since the last release. If a check fails, nothing is published, and a version that is already released is refused. [The desktop README](desktop/README.md#how-a-release-reaches-installed-apps) explains how installed apps find it.

### Contribute

- [AGENTS.md](AGENTS.md) has the coding rules and the test conventions. Read it before your first change.
- The front end and the back end meet only at the HTTP API and event stream in [docs/architecture.md](docs/architecture.md) and their types in [`packages/contract/`](packages/contract/README.md). A change to either updates both, in the same pull request.
- Pull requests follow the [template](.github/PULL_REQUEST_TEMPLATE.md).

## Map of the docs

| Doc | What it covers |
|---|---|
| [docs/architecture.md](docs/architecture.md) | How CDK is built: what it stores, the HTTP API, the event stream, how a request runs, errors, tools, sessions, workspaces, and the [Terms](docs/architecture.md#terms) every doc uses |
| [docs/drivers.md](docs/drivers.md) | How the back end runs Claude, what Claude may use, and why |
| [docs/accessibility.md](docs/accessibility.md) | How CDK's own interface meets WCAG 2.2 AA, criterion by criterion |
| [back-end/README.md](back-end/README.md) | Running the back end, its settings, the scripted agent, its logs, and its scripts |
| [back-end/src/agent/README.md](back-end/src/agent/README.md) | The driver interface and the instructions the agent gets |
| [back-end/src/pipeline/README.md](back-end/src/pipeline/README.md) | The runner, the session service, and the event service |
| [back-end/src/routes/README.md](back-end/src/routes/README.md) | Which file holds which API routes |
| [back-end/kit/README.md](back-end/kit/README.md) | The D2L Content Development Kit: the skills, the QA gate, the emulator, and the probes |
| [packages/contract/README.md](packages/contract/README.md) | The shared TypeScript types for the API and the event stream |
| [front-end/README.md](front-end/README.md) | The browser app, the stub back end, and the browser tests |
| [desktop/README.md](desktop/README.md) | The desktop app: how it runs the back end, updates itself, and is packaged |
| [AGENTS.md](AGENTS.md) | Coding rules and test conventions |

## Project background

CDK began as a capstone project at St. Cloud State University, building on a D2L kit from an earlier internship prototype. [docs/Capstone_Project_Proposal.pdf](docs/Capstone_Project_Proposal.pdf) is the team's original proposal. The design has changed since then, and the docs above describe CDK as it is built.
