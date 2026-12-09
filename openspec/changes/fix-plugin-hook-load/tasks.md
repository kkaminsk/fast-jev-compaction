## 1. Build the plugin

- [x] 1.1 Confirm `tsconfig.json` emits `dist/` from `src/` (`outDir: dist`, `rootDir: src`); ensure a `build` script (`tsc`) exists in `package.json`. Run it and verify `dist/compact.js`, `dist/request.js`, `dist/types.js`, and the rest of `src/` are emitted.
- [x] 1.2 Add a `prepare` script (`"prepare": "npm run build"`) so `npm install` regenerates `dist/` for npm consumers.

## 2. Point the hook at the built output

- [x] 2.1 In `hooks/fast-jev.ts`, change the value imports `../src/compact.js` → `../dist/compact.js` and `../src/request.js` → `../dist/request.js` (and the `../src/types.js` type import → `../dist/types.js`). Verify `node --experimental-strip-types hooks/fast-jev.ts` no longer throws `ERR_MODULE_NOT_FOUND`.

## 3. Ship the build with the installed plugin

- [x] 3.1 Ensure `.gitignore` does not exclude `dist/` and `package.json` `files` includes `dist`; commit the built `dist/`.
- [x] 3.2 Verify a fresh `git clone` of the repo contains `dist/` with every module the hook imports (simulating Claude Code's clone-based install, which does not build). _(dist/ is tracked — `git ls-files dist` lists 28 files incl. compact.js/request.js/types.js.)_

## 4. Reconcile version metadata

- [x] 4.1 Set `package.json` `version` and `.claude-plugin/plugin.json` `version` to the same value (bump to the next release, e.g. `0.3.1`).
- [x] 4.2 Add a check (script or test) that fails when the two declared versions differ.
- [x] 4.3 Extend `scripts/check-version.mjs` to also compare the `fast-jev-compaction` entry in `.claude-plugin/marketplace.json` and name the file that disagrees. Verify it fails on the current tree (marketplace says `0.3.0`), then set the marketplace entry to `0.3.1` and verify `npm run check:version` passes.

## 5. Verify hook loading automatically

- [x] 5.1 Add a load smoke check that imports the hook entry under Node (mirroring Claude Code's function-hook loader as closely as determinable) and asserts it loads with no resolution error; wire it into `prepublishOnly` and/or CI. _(`scripts/check-hook-load.mjs`, wired into `verify`/`prepublishOnly`.)_
- [x] 5.2 Add a "dist is up to date" check (rebuild and fail if `git status` shows changes under `dist/`) so the committed build cannot silently drift from `src/`. _(`scripts/check-dist.mjs`.)_

## 6. End-to-end confirmation and docs

- [ ] 6.1 Install the fixed plugin from the fork, enable function hooks, restart Claude Code, and verify `claude plugin list` shows `fast-jev-compaction` as `enabled` (not `failed to load`) and `/doctor` reports no fast-jev error. _(USER STEP — left unchecked. Installing + enabling function hooks arms the data-egress hook, which the harness hard-blocks for the agent; the maintainer/user must do this in their own Claude Code. The load path is proven by `node --experimental-strip-types hooks/fast-jev.ts` exiting 0 and `check:hook-load`.)_
- [x] 6.2 Update the README so the function-hooks prerequisite (`CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`) and the `TYPESAFE_API_KEY` requirement are clearly stated as separate from the load fix.
