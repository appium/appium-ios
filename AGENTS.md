# Agent guide

## Architecture

`packages/<name>/architecture/*.c4` is the source of truth for the component boundaries of every
package that has an `architecture/` folder. CI runs `npm run arch:check`
([`@appium/archward`](https://www.npmjs.com/package/@appium/archward)).

- Before adding or moving code, find the owning component (`metadata.paths`) and respect its
  allowed dependencies. New files must be covered by a component's `paths`.
- Fix a failing check by changing the code. Do not add edges to the model or entries to
  `baseline.json` to make it pass, unless the new dependency is intended; then update the `.c4`
  files in the same change and explain why in the PR description.
- Remove `baseline.json` entries when you fix the violation they cover
  (`npm run arch:baseline` rewrites the baselines).
- Keep component descriptions and the paths they own in sync with the code.
- Type-only import cycles fail the check. The only tolerated ones are the baselined mixin cycles in `coresim`,
  `simctl`, `remote-debugger` and `detox-plugin` (command modules type `this` as their host class); each carries a `reason`.
  Do not set `typeOnlyCycles: "ignore"`.
- `remotexpc`'s `service-types` is an interface hub: services implement its interfaces and it names the data
  types they define (type-only), so it and those services depend on each other by design. This is only valid while
  the file-level import graph stays acyclic, which the check enforces; do not add such mutual edges elsewhere.
- Preview a package's diagrams with `npx likec4 start packages/<name>/architecture`.
- Packages without a model (`xcode`, `devicectl`, `uicatalog`) are not checked.
