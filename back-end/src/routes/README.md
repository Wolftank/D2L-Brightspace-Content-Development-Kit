# back-end/src/routes

This folder holds the back end's API routes, one file per resource of the [HTTP API](../../../docs/architecture.md#http-api). A route parses and validates its input, calls one service, and shapes the response.

| File | Routes |
|---|---|
| `me.ts`, `health.ts` | Identity, and whether the back end is up |
| `agent.ts` | Start the agent's sign-in |
| `settings.ts` | Read and change the instructor's settings |
| `projects.ts` | List, create, read, rename, change the avenue of, and delete projects |
| `files.ts` | Upload a file to a project, and list its files |
| `messages.ts` | List a chat, and accept an instructor message and start its turn |
| `turns.ts` | Cancel a turn |
| `builds.ts` | Read a build, download it as a zip, and restore it |
| `events.ts` | A project's event stream over Server-Sent Events |

The preview origin's routes are in `../preview/`.
