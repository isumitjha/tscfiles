# Contributing

Bug reports and focused pull requests are welcome. For anything larger than a small fix, open an issue first so we can agree on the scope.

## Development

Requires Node.js 22 or newer.

```sh
npm ci
npm run build   # compiles to dist/; the README says how to run the command
npm run check   # lint, typecheck, tests and build, as CI runs them
```

Work on a branch (`feat/…`, `fix/…`, `docs/…`), keep commits focused, and use [Conventional Commits](https://www.conventionalcommits.org/) messages such as `fix: handle empty input`. Add a test for any behaviour you change and note user-visible changes in `CHANGELOG.md`.

Keep it safe and quiet: no network requests or telemetry, no commands run through a shell, and no new runtime dependency without a clear reason. Changes that need any of these will not be accepted.
