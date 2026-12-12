# @cdk/contract

This package is the HTTP API and event stream contract from [docs/architecture.md](../../docs/architecture.md), as TypeScript types: the resources, the request and response bodies, and the payload of every event kind. Installing the repository is in the [root README](../../README.md#for-developers-run-test-and-release-cdk).

## How it is used

The back end and the front end both import it with `import type { … } from '@cdk/contract'`, so a field renamed here fails typecheck on both sides. It holds types only, so nothing loads it at runtime.

## Changing it

Change `src/index.ts` and `docs/architecture.md` in the same pull request, then run `npm run typecheck` at the repository root, which checks this package, the back end, and the front end.
