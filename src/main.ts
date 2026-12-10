import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { check } from "./check.ts";
import { type Diagnostic, formatDiagnostic } from "./diagnostics.ts";
import { changedFiles } from "./git.ts";
import { givenPath } from "./paths.ts";
import { NoTsconfigError, type Project, Projects, SetupError } from "./project.ts";

const HELP = `Usage: tscfiles [options] <file...>
       tscfiles [options] --changed [file...]

Type-check only the given files with the project's own TypeScript and the tsconfig that
includes each file, and report the errors in those files.

Options:
  -p, --project <tsconfig>  check every file with this tsconfig instead of finding one
      --changed             also check the TypeScript files that differ from git's HEAD,
                            and new files that git does not ignore
      --all                 also report errors in files that the given files import
      --vue                 run vue-tsc instead of tsc, for .vue files
      --json                print the result as JSON
      --ignore <codes>      do not report errors with these codes, such as TS6133;
                            repeat it or separate codes with commas
      --timeout <seconds>   stop tsc after this many seconds (default: 600)
  -h, --help                show this help
  -v, --version             show the version

Exit status: 0 no errors, 1 type errors, 2 usage or setup error.
Put -- before file names that start with a dash.
`;

export interface Io {
    /** Directory that file arguments and printed paths are relative to. */
    cwd: string;
    stdout(text: string): void;
    stderr(text: string): void;
    /** Aborting stops a running tsc; temporary files are removed before main() settles. */
    signal?: AbortSignal;
}

function version(): string {
    const manifest = new URL("../package.json", import.meta.url);
    return JSON.parse(readFileSync(manifest, "utf8")).version;
}

export async function main(argv: string[], io: Io): Promise<number> {
    let parsed: ReturnType<typeof parse>;
    try {
        parsed = parse(argv);
    } catch (error) {
        io.stderr(`tscfiles: ${(error as Error).message}\nRun tscfiles --help for usage.\n`);
        return 2;
    }
    const { values, positionals } = parsed;
    if (values.help) {
        io.stdout(HELP);
        return 0;
    }
    if (values.version) {
        io.stdout(`${version()}\n`);
        return 0;
    }
    const timeout = Number(values.timeout ?? 600);
    if (!Number.isFinite(timeout) || timeout <= 0) {
        io.stderr("tscfiles: --timeout needs a number of seconds above 0\n");
        return 2;
    }
    const ignore = new Set<number>();
    for (const code of (values.ignore ?? []).flatMap((list) => list.split(","))) {
        const number = /^\s*(?:TS)?(\d+)\s*$/i.exec(code)?.[1];
        if (number === undefined) {
            io.stderr(`tscfiles: --ignore needs error codes such as TS6133, not '${code}'\n`);
            return 2;
        }
        ignore.add(Number(number));
    }
    if (positionals.length === 0 && !values.changed) {
        io.stderr("tscfiles: no files given\nRun tscfiles --help for usage.\n");
        return 2;
    }
    try {
        return await run(positionals, {
            ...io,
            cwd: realpathSync.native(io.cwd),
            project: values.project,
            changed: values.changed ?? false,
            all: values.all ?? false,
            vue: values.vue ?? false,
            json: values.json ?? false,
            ignore,
            // setTimeout() fires at once for anything above 2^31 - 1 milliseconds (24.8 days).
            timeoutMs: Math.min(timeout * 1000, 2 ** 31 - 1),
        });
    } catch (error) {
        if (error instanceof SetupError) {
            io.stderr(`tscfiles: ${error.message}\n`);
            return 2;
        }
        throw error;
    }
}

function parse(argv: string[]) {
    return parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: {
            project: { type: "string", short: "p" },
            changed: { type: "boolean" },
            all: { type: "boolean" },
            vue: { type: "boolean" },
            json: { type: "boolean" },
            timeout: { type: "string" },
            ignore: { type: "string", multiple: true },
            help: { type: "boolean", short: "h" },
            version: { type: "boolean", short: "v" },
        },
    });
}

interface Settings extends Io {
    project: string | undefined;
    changed: boolean;
    all: boolean;
    vue: boolean;
    json: boolean;
    ignore: Set<number>;
    timeoutMs: number;
}

/** Each argument as an absolute path, once, in the order given. */
function resolveFiles(names: string[], cwd: string): string[] {
    const files = new Map<string, string>();
    const problems: string[] = [];
    for (const name of names) {
        const absolute = path.resolve(cwd, name);
        const stat = statSync(absolute, { throwIfNoEntry: false });
        if (/[\r\n]/.test(name)) {
            // tsc prints one diagnostic per line, so such a name could not be told apart.
            problems.push(`${JSON.stringify(name)}: file names with line breaks are not supported`);
        } else if (!stat) {
            problems.push(`${name}: no such file`);
        } else if (!stat.isFile()) {
            problems.push(`${name}: not a file`);
        } else {
            const real = realpathSync.native(absolute);
            if (!files.has(real)) {
                files.set(real, givenPath(absolute, real));
            }
        }
    }
    if (problems.length > 0) {
        throw new SetupError(problems.join("\n"));
    }
    return [...files.values()];
}

function projectFile(name: string, cwd: string): string {
    let config = path.resolve(cwd, name);
    if (statSync(config, { throwIfNoEntry: false })?.isDirectory()) {
        config = path.join(config, "tsconfig.json");
    }
    if (!statSync(config, { throwIfNoEntry: false })?.isFile()) {
        throw new SetupError(`--project ${name}: no such file`);
    }
    return realpathSync(config);
}

// The files tsc checks as TypeScript; vue-tsc adds .vue.
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];

async function run(names: string[], settings: Settings): Promise<number> {
    const { cwd } = settings;
    const changed = settings.changed
        ? changedFiles(cwd, settings.vue ? [...EXTENSIONS, ".vue"] : EXTENSIONS)
        : [];
    if (settings.changed && names.length + changed.length === 0) {
        settings.stderr("tscfiles: no TypeScript files have changed\n");
    }
    const named = new Set(resolveFiles(names, cwd));
    const files = resolveFiles([...names, ...changed], cwd);
    const projects = new Projects(settings.vue, cwd);
    try {
        return await report(files, projects, settings, named);
    } finally {
        projects.close();
    }
}

async function report(
    files: string[],
    projects: Projects,
    settings: Settings,
    named: Set<string>,
): Promise<number> {
    const { cwd } = settings;
    const relative = (file: string) => path.relative(cwd, file);
    const groups = new Map<Project, string[]>();
    if (settings.project) {
        groups.set(projects.load(projectFile(settings.project, cwd)), files);
    } else {
        for (const file of files) {
            let found: ReturnType<Projects["find"]>;
            try {
                found = projects.find(file);
            } catch (error) {
                // --changed can list a file that belongs to no project, such as a script at the
                // top of the repository. A file named on the command line still has to have one.
                if (!(error instanceof NoTsconfigError) || named.has(file)) {
                    throw error;
                }
                settings.stderr(
                    `tscfiles: warning: no tsconfig.json above ${relative(file)}; skipping it\n`,
                );
                continue;
            }
            const { project, included } = found;
            if (!included) {
                settings.stderr(
                    `tscfiles: warning: no tsconfig includes ${relative(file)}; ` +
                        `checking it with ${relative(project.config)}\n`,
                );
            }
            groups.set(project, [...(groups.get(project) ?? []), file]);
        }
    }

    const shown: Diagnostic[] = [];
    const hidden = new Set<string>();
    const ignored = new Set<string>();
    const seen = new Set<string>();
    const id = (d: Diagnostic) => JSON.stringify([d.file, d.line, d.column, d.code, d.message]);
    for (const [project, group] of groups) {
        const result = await check(project, group, settings);
        settings.stderr(result.other);
        const mine = new Set(group.map((file) => project.key(file)));
        for (const diagnostic of result.diagnostics) {
            const { file } = diagnostic;
            // Errors without a file, such as an option the project's tsconfig sets wrongly,
            // concern every file checked, and so do errors in a tsconfig, which TypeScript 7
            // reports where it finds them.
            const relevant =
                file === undefined || file.endsWith(".json") || mine.has(project.key(file));
            if (settings.ignore.has(diagnostic.code)) {
                if ((relevant || settings.all) && diagnostic.category === "error") {
                    ignored.add(id(diagnostic));
                }
            } else if (!relevant && !settings.all) {
                if (diagnostic.category === "error") {
                    hidden.add(id(diagnostic));
                }
            } else if (!seen.has(id(diagnostic))) {
                seen.add(id(diagnostic));
                shown.push(diagnostic);
            }
        }
    }
    // A file passed for one tsconfig can show up in another tsconfig's run through an import.
    const hiddenCount = [...hidden].filter((key) => !seen.has(key)).length;
    const errors = shown.filter((d) => d.category === "error").length;

    if (settings.json) {
        const report = {
            diagnostics: shown.map((d) => ({
                file: d.file === undefined ? null : relative(d.file),
                line: d.line ?? null,
                column: d.column ?? null,
                category: d.category,
                code: d.code,
                message: d.message,
            })),
            hidden: hiddenCount,
            ignored: ignored.size,
            projects: [...groups].map(([project, group]) => ({
                tsconfig: relative(project.config),
                typescript: project.typescript.tool.version,
                files: group.map(relative),
            })),
        };
        settings.stdout(`${JSON.stringify(report, null, 2)}\n`);
    } else {
        for (const diagnostic of shown) {
            settings.stdout(`${formatDiagnostic(diagnostic, cwd)}\n`);
        }
        const summary = [];
        if (errors > 0) {
            summary.push(`Found ${plural(errors, "error")}.`);
        }
        if (hiddenCount > 0) {
            summary.push(
                `${plural(hiddenCount, "error")} in other files ${was(hiddenCount)} not reported; ` +
                    "--all shows them.",
            );
        }
        if (ignored.size > 0) {
            summary.push(
                `${plural(ignored.size, "error")} with a code passed to --ignore ${was(ignored.size)} ` +
                    "not reported.",
            );
        }
        if (summary.length > 0) {
            settings.stdout(`${shown.length > 0 ? "\n" : ""}${summary.join(" ")}\n`);
        }
    }
    return errors > 0 ? 1 : 0;
}

function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function was(count: number): string {
    return count === 1 ? "was" : "were";
}
