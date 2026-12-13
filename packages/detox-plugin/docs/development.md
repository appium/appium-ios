# Development

## Adding a command

Commands live in `lib/commands/*.ts` as functions with `this: DetoxXcuitestPlugin`, plus a `declare module '../plugin.js'`
entry that types them on the class. List each one in `lib/commands/index.ts`; `plugin.ts` assigns that list to the
plugin prototype. Session lifecycle (`createSession`, `deleteSession`) and the overridable hooks stay in the class.
`mobile:` commands also need an entry in `executeMethodMap`.
