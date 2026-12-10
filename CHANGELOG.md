# Changelog

Notable changes to this project. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0]

### Added

- `--changed` checks the TypeScript files that differ from git's `HEAD`, staged or not, and new files that git does not ignore, without lint-staged. Changed files with no tsconfig above them are skipped with a warning.
- `--ignore <codes>` leaves errors with the given codes, such as `TS6133`, out of the report and the exit code, and says how many it left out.
- TypeScript 7 support. Its native `tsc` checks the files, and tscfiles reads tsconfig files through TypeScript 7's `typescript/unstable/sync` API, since it has no compiler API in JavaScript. Errors that TypeScript 7 reports inside a tsconfig are always shown.

## [0.1.0]

### Added

- `tscfiles <file...>` type-checks only the given files with the tsconfig that includes each one: the nearest `tsconfig.json` above the file, a project it lists in `references`, or one further up. In a monorepo, each tsconfig's files are checked in a separate run with that tsconfig's options.
- The check runs on a temporary tsconfig that extends the project's own, lists the given files and the declaration files the project includes, and turns off everything that writes output. It lives in a private directory next to the project's tsconfig and is removed after the run, also when `tsc` fails, times out or the run is interrupted. The project's tsconfig files are never changed.
- The project's own TypeScript 5 or 6 does the checking, run without a shell and never replaced by a global `tsc`; `--vue` runs the project's `vue-tsc`.
- Only errors in the given files are reported, with a count of the errors left out from imported files; `--all` reports those too.
- Exit status 0 for no errors, 1 for type errors and 2 when nothing could be checked, for lint-staged and pre-commit hooks. `--json` prints the result as JSON, `--project` picks the tsconfig, and `--timeout` limits how long `tsc` may run.
