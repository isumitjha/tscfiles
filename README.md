# tscfiles

[![CI](https://github.com/isumitjha/tscfiles/actions/workflows/ci.yml/badge.svg)](https://github.com/isumitjha/tscfiles/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Type-check only the files you pass, with the project's own tsconfig and TypeScript. It is meant for pre-commit hooks and lint-staged, and for anything else that changed a few files and wants to know whether they still type-check, without waiting for the whole project.

`tsc` cannot do this itself ([microsoft/TypeScript#27379](https://github.com/microsoft/TypeScript/issues/27379), open since 2018). Given file names, TypeScript 5 ignores `tsconfig.json` and checks them with default options, so `paths`, `jsx`, `strict` and the global type declarations are all missing. TypeScript 6 refuses instead:

```console
$ npx tsc --noEmit src/main.ts
error TS5112: tsconfig.json is present but will not be loaded if files are specified on commandline. Use '--ignoreConfig' to skip this error.
```

`tscfiles` finds the tsconfig that includes each file, writes a temporary tsconfig that extends it and lists only those files, and runs the project's `tsc` on that:

```console
$ npx tscfiles src/api/user.ts src/components/Avatar.tsx
src/api/user.ts(14,7): error TS2322: Type 'string' is not assignable to type 'number'.

Found 1 error.
```

## Install

tscfiles is not on npm. Install it from GitHub into the project:

```sh
npm install --save-dev github:isumitjha/tscfiles
```

npm builds it from source during the install (its `prepare` script compiles it with `tsc`), so the first install also downloads the build tools. Add `#v0.1.0` to the URL to pin a release. It needs Node.js 22 or newer (22.12 or newer for TypeScript 7), and TypeScript 5.0 or newer up to 7.x installed in the project.

## Use it

With [lint-staged](https://github.com/lint-staged/lint-staged), which adds the staged file names to the command, in `package.json`:

```json
{
  "lint-staged": {
    "*.{ts,tsx,mts,cts}": "tscfiles"
  }
}
```

With [pre-commit](https://pre-commit.com/), in `.pre-commit-config.yaml`:

```yaml
repos:
  - repo: local
    hooks:
      - id: tscfiles
        name: tscfiles
        entry: node_modules/.bin/tscfiles
        language: system
        types_or: [ts, tsx]
```

Or by hand, for the files you name, or for everything you changed since the last commit:

```sh
npx tscfiles src/api/user.ts src/api/user.test.ts
npx tscfiles --changed
```

`--changed` asks git for the `.ts`, `.tsx`, `.mts` and `.cts` files (and `.vue` with `--vue`) that differ from `HEAD`, staged or not, plus new files that git does not ignore, anywhere in the repository. Deleted files are skipped and renamed files are checked under their new name. A changed file with no `tsconfig.json` above it, such as a script at the top of the repository, is skipped with a warning. Files named on the command line are checked as well, and must have one. When nothing has changed it says so and exits 0. In a pre-commit hook, prefer lint-staged, which passes exactly the staged files.

Put `--` before file names that start with a dash: `tscfiles -- -draft.ts`. Without it the name is read as an option and rejected.

| Option | What it does |
| ------ | ------------ |
| `--changed` | Also check the TypeScript files that differ from git's `HEAD`, and new files that git does not ignore |
| `-p, --project <tsconfig>` | Check every file with this tsconfig (or the `tsconfig.json` in this directory) instead of finding one per file |
| `--all` | Also report errors in the files that the given files import |
| `--vue` | Run the project's `vue-tsc` instead of `tsc`, for `.vue` files |
| `--json` | Print the result as JSON |
| `--ignore <codes>` | Do not report errors with these codes, such as `TS6133`; repeat it or separate codes with commas |
| `--timeout <seconds>` | Stop `tsc` after this long and exit 2 (default 600) |
| `-h, --help`, `-v, --version` | Show the usage or the version |

| Exit code | Meaning |
| --------- | ------- |
| 0 | No errors were reported |
| 1 | Type errors were reported |
| 2 | Nothing could be checked: bad arguments, a missing file, no tsconfig or a tsconfig that does not parse, no TypeScript in the project, or `tsc` crashed or timed out |

## Which tsconfig checks a file

For each file, tscfiles looks for `tsconfig.json` in the file's directory, then in each directory above it. The first one that includes the file wins: through its `files` and `include` (minus `exclude`), or through one of the projects it lists in `references`, followed recursively. That covers monorepos where each package has its own tsconfig, and solution-style configs such as Vite's, where `tsconfig.json` only references `tsconfig.app.json` and `tsconfig.node.json`. `extends` chains, `paths`, `${configDir}` and the other options apply as they do for `tsc -p`, apart from the output options described under [How it works](#how-it-works).

The search starts from the file's path as given, so a file reached through a symlink belongs to the tsconfig around the link, as it does for `tsc -p`. A tsconfig further up that cannot be read, such as one in a parent folder with no TypeScript installed next to it, is passed over. A file that no tsconfig includes, such as a script outside `include`, is checked with the nearest `tsconfig.json`, and tscfiles prints a warning saying so. `--project` skips the search.

Files are grouped by tsconfig, and each group is one `tsc` run, so a monorepo commit that touches two packages checks each package with its own options.

## What gets reported

`tsc` checks the given files together with everything they import, so their types are real. By default tscfiles prints only the errors in the files you passed, plus errors that concern the whole run, such as an error in a tsconfig or a missing `@types` package. Errors that `tsc` found in imported files are counted and mentioned at the end; `--all` prints them too. The rest of the project is not checked, apart from its declaration files, which are included for their global types.

```console
$ npx tscfiles src/main.ts
1 error in other files was not reported; --all shows them.
```

`tsc` has no option to ignore an error code ([microsoft/TypeScript#19139](https://github.com/microsoft/TypeScript/issues/19139)), and `// @ts-expect-error` works line by line. `--ignore` drops the codes you name from the report and the exit code, in every file, and says how many errors it dropped:

```console
$ npx tscfiles --ignore TS6133,TS6196 src/api/user.ts
1 error with a code passed to --ignore was not reported.
```

Keep the list short: an ignored code is ignored everywhere, including in the next file that has a real problem of that kind.

`--json` prints the same as one JSON object. Paths are relative to the current directory; `file`, `line` and `column` are `null` for errors that are not about one file. On exit code 2 nothing is printed to standard output and the reason is on standard error.

```json
{
  "diagnostics": [
    {
      "file": "src/api/user.ts",
      "line": 14,
      "column": 7,
      "category": "error",
      "code": 2322,
      "message": "Type 'string' is not assignable to type 'number'."
    }
  ],
  "hidden": 0,
  "ignored": 0,
  "projects": [
    {
      "tsconfig": "tsconfig.app.json",
      "typescript": "5.9.3",
      "files": ["src/api/user.ts", "src/components/Avatar.tsx"]
    }
  ]
}
```

## How it works

For each tsconfig, tscfiles writes a temporary tsconfig like this one and runs `tsc -p <it> --pretty false` in the tsconfig's directory:

```json
{
  "extends": "/repo/tsconfig.app.json",
  "compilerOptions": { "noEmit": true, "composite": false, "incremental": false, "...": "..." },
  "files": ["/repo/src/api/user.ts", "/repo/src/components/Avatar.tsx", "/repo/src/vite-env.d.ts"],
  "include": []
}
```

- **Declaration files stay.** `files` holds the given files plus every declaration file the project's tsconfig includes (`.d.ts`, `.d.mts`, `.d.cts` and `.d.*.ts`), so `declare module '*.svg'`, `vite-env.d.ts` and other global declarations still apply. TypeScript itself works out which files the tsconfig includes, so `include`, `exclude` and `files` mean exactly what they mean to `tsc`: TypeScript 5 and 6 through their compiler API, TypeScript 7 through its `typescript/unstable/sync` API and `tsc --showConfig`.
- **Nothing is emitted.** The run sets `noEmit` and turns off `composite`, `incremental` and `emitDeclarationOnly`, and clears `outDir`, `declarationDir`, `mapRoot`, `sourceRoot` and `tsBuildInfoFile`, so no JavaScript, declaration or `.tsbuildinfo` file is written. A `composite` project keeps `declaration` on, which `isolatedDeclarations` needs, and a tsconfig with `references` loses `rootDir`, since the files of the referenced projects are read from source and are never under it.
- **Your files are not touched.** No tsconfig of the project is ever written. The temporary tsconfig goes in a new directory, `.tscfiles-XXXXXX`, next to the tsconfig it extends, created with a random name and readable only by you. It is not in the system temporary directory because TypeScript resolves `types` such as `node` or `vite/client` from where the tsconfig lives, and would not find them there. The directory is removed when the run ends, also when `tsc` fails, times out or the run is interrupted with Ctrl-C or `SIGTERM`.
- **The project's own TypeScript.** `tsc` comes from the `typescript` package in the nearest `node_modules` above the tsconfig, and runs with the same Node.js as tscfiles, never through a shell. There is no fallback to a global `tsc`: without TypeScript in the project, tscfiles exits 2. File names reach `tsc` only inside the temporary tsconfig, never as arguments, so no file name can be read as a `tsc` option.

## Limitations

- **Files that import the given files are not checked.** Changing an exported type can break a file you did not pass. Keep a full `tsc --noEmit` or `tsc -b` in CI.
- **Global declarations must be in declaration files.** A `.ts` file without imports or exports that declares globals is only part of the check when you pass it.
- **Referenced projects are read from source.** An import from another project in `references` is checked from its `.ts` files with the options of the importing file's tsconfig, not from that project's built `.d.ts` output, so nothing has to be built first. Errors in those files only show with `--all`.
- **TypeScript 7 support relies on an unstable API.** TypeScript 7 has no compiler API in JavaScript, so tscfiles reads tsconfig files through `typescript/unstable/sync`, which a later 7.x release may change. It is tested with TypeScript 7.0. That API also accepts a tsconfig that does not parse, so with TypeScript 7 the error comes from `tsc`, located in the tsconfig, with exit code 1 rather than 2. `vue-tsc` does not run on TypeScript 7, so `--vue` needs TypeScript 5 or 6.
- **`node_modules` is required.** Yarn Plug'n'Play installs have none, so tscfiles cannot find TypeScript there.
- **`SIGKILL` leaves the temporary directory behind**, since nothing can run after it. It is safe to delete, and `.tscfiles-*` can go in `.gitignore`.

## Development

Requires Node.js 22 or newer; the tests run `src/cli.ts` directly, which needs 22.18 or newer. CI runs on Node.js 22, 24 and 26.

| Command | What it does |
| ------- | ------------ |
| `npm run dev` | Compile `src/` to `dist/` again whenever a file changes |
| `npm run lint` | Biome lint and format check |
| `npm run format` | Apply Biome formatting and safe fixes |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest tests |
| `npm run build` | Compile `src/` to `dist/` |
| `npm run check` | Lint, typecheck, test and build, as CI does |

`node dist/cli.js <file...>` runs the build, and `node src/cli.ts <file...>` runs the source directly. There are no runtime dependencies. `src/project.ts` finds TypeScript and the tsconfig for each file, `src/paths.ts` compares paths, `src/check.ts` writes the temporary tsconfig and runs `tsc`, `src/diagnostics.ts` reads its output, `src/git.ts` lists changed files, and `src/main.ts` handles the options and the report.

The tests build small projects in temporary directories and run real TypeScript 5.0, 5.9, 6.0 and 7.0 against them (the `typescript-5.0`, `typescript-5`, `typescript` and `typescript-7` devDependencies), including monorepos, project references, `extends` chains, global declaration files and path aliases. Stand-ins for `tsc` and `vue-tsc` cover crashes, timeouts, interruption and the contents of the temporary tsconfig, and `src/package.test.ts` installs the packed package into a project and runs it.

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
