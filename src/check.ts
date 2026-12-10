import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Diagnostic, parseDiagnostics } from "./diagnostics.ts";
import { findTool, type Project, SetupError, type Tool } from "./project.ts";

export interface Options {
    vue: boolean;
    timeoutMs: number;
    signal?: AbortSignal;
}

export interface Result {
    diagnostics: Diagnostic[];
    /** Output of tsc that is not a diagnostic, such as warnings from Node.js. */
    other: string;
}

// `foo.d.ts`, `foo.d.mts`, `foo.d.cts`, and `foo.d.css.ts` for allowArbitraryExtensions.
const DECLARATION = /\.d\.(?:[^/\\]+\.)?[cm]?ts$/;

/**
 * A tsconfig that extends the project's own and selects only `files`, plus the declaration files
 * the project includes, so that global types and `declare module` shims still apply. It never
 * emits, so options that only place or cache output are cleared; left in, they would point at
 * the temporary directory.
 */
export function temporaryConfig(project: Project, files: string[]): object {
    const { options } = project;
    const given = new Set(files);
    const declarations = project.roots.filter((f) => DECLARATION.test(f) && !given.has(f));
    const compilerOptions: Record<string, unknown> = {
        noEmit: true,
        emitDeclarationOnly: false,
        composite: false,
        incremental: false,
        tsBuildInfoFile: null,
        outDir: null,
        declarationDir: null,
        mapRoot: null,
        sourceRoot: null,
    };
    // `composite` turns on `declaration`, which `isolatedDeclarations` needs.
    if (options.composite) {
        compilerOptions.declaration = true;
    }
    // Paths that the project's tsconfig chain spells with ${configDir} would otherwise resolve
    // against the temporary directory. TypeScript has already made them absolute; `paths`
    // entries stay relative to `baseUrl`, or to the tsconfig that sets `paths`.
    for (const name of ["baseUrl", "rootDirs", "typeRoots"]) {
        if (options[name] !== undefined) {
            compilerOptions[name] = options[name];
        }
    }
    // `rootDir` only lays out output, and tsc -p never checks the files of a referenced project
    // against it. Here they are read from source, so with references it is cleared.
    if (options.rootDir !== undefined) {
        compilerOptions.rootDir = project.references.length > 0 ? null : options.rootDir;
    }
    // Relative `types` entries resolve against the tsconfig tsc is given.
    if (options.types) {
        compilerOptions.types = options.types.map((name) =>
            /^\.\.?([/\\]|$)/.test(name) ? path.resolve(path.dirname(project.config), name) : name,
        );
    }
    if (options.paths) {
        const base = String(
            options.baseUrl ?? options.pathsBasePath ?? path.dirname(project.config),
        );
        compilerOptions.paths = Object.fromEntries(
            Object.entries(options.paths).map(([alias, targets]) => [
                alias,
                targets.map((target) => path.resolve(base, target)),
            ]),
        );
    }
    return {
        extends: project.config,
        compilerOptions,
        files: [...files, ...declarations],
        include: [],
    };
}

/** Runs the project's tsc (or vue-tsc) on `files` and returns what it reports. */
export async function check(project: Project, files: string[], options: Options): Promise<Result> {
    // tsc prints paths relative to the real working directory, whatever path led to it.
    const cwd = realpathSync(path.dirname(project.config));
    const runner: Tool | undefined = options.vue
        ? findTool("vue-tsc", "vue-tsc", cwd)
        : project.typescript.tool;
    if (!runner) {
        throw new SetupError(
            `vue-tsc is not installed in ${cwd} or any directory above it; ` +
                "install it with npm install --save-dev vue-tsc",
        );
    }
    // A private directory next to the project's tsconfig, not in the system temp directory:
    // TypeScript resolves `types` and the default `typeRoots` from where the tsconfig it was
    // given lives, so a tsconfig elsewhere would lose @types packages and `vite/client`.
    let dir: string;
    try {
        dir = mkdtempSync(path.join(cwd, ".tscfiles-"));
    } catch (error) {
        throw new SetupError(`cannot create a temporary directory in ${cwd}: ${message(error)}`);
    }
    try {
        // Not named tsconfig.json: Vite's dev server reloads the page when one appears or goes.
        const config = path.join(dir, "tsconfig.tscfiles.json");
        writeFileSync(config, `${JSON.stringify(temporaryConfig(project, files), null, 2)}\n`, {
            flag: "wx",
            mode: 0o600,
        });
        const name = options.vue ? "vue-tsc" : "tsc";
        const run = await spawnNode(runner.bin, ["-p", config, "--pretty", "false"], cwd, options);
        if (run.timedOut) {
            throw new SetupError(
                `${name} did not finish within ${options.timeoutMs / 1000} seconds`,
            );
        }
        const { diagnostics, other } = parseDiagnostics(run.stdout, cwd);
        const failed = run.signal !== null || run.code === null || run.code > 2;
        if (failed || (run.code !== 0 && diagnostics.length === 0)) {
            const output = `${run.stdout}${run.stderr}`.trim();
            const status = run.signal
                ? `was killed by ${run.signal}`
                : `exited with code ${run.code}`;
            throw new SetupError(`${name} ${status}${output ? `:\n${output}` : ""}`);
        }
        for (const diagnostic of diagnostics) {
            // A problem with the temporary tsconfig, such as a file tsc cannot read, is about
            // the whole run, and the file it points at is gone once the run ends.
            if (diagnostic.file === config) {
                diagnostic.file = undefined;
                diagnostic.line = undefined;
                diagnostic.column = undefined;
            }
        }
        const lines = other.length > 0 ? `${other.join("\n")}\n` : "";
        return { diagnostics, other: `${lines}${run.stderr}` };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

interface Run {
    code: number | null;
    signal: NodeJS.Signals | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
}

/** Runs a JavaScript file with this Node.js, without a shell. */
function spawnNode(script: string, args: string[], cwd: string, options: Options): Promise<Run> {
    return new Promise((resolve, reject) => {
        const group = process.platform !== "win32";
        const child = spawn(process.execPath, [script, ...args], {
            cwd,
            // TypeScript 7's native tsc takes its working directory from PWD when PWD names the
            // same directory, such as through a symlink, and prints paths relative to that.
            env: { ...process.env, PWD: cwd },
            stdio: ["ignore", "pipe", "pipe"],
            // TypeScript 7's launcher runs the compiler as a child process of its own on Windows
            // and on Node.js before 22.15. A process group of its own lets both be stopped.
            detached: group,
        });
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
            stdout += chunk;
        });
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
            stderr += chunk;
        });
        const stop = (signal: NodeJS.Signals) => {
            try {
                if (group && child.pid !== undefined) {
                    process.kill(-child.pid, signal);
                } else {
                    child.kill(signal);
                }
            } catch {
                // It has already exited.
            }
            // Where there is no group, a compiler that outlives its launcher keeps the pipes
            // open; stop waiting for them.
            child.stdout.destroy();
            child.stderr.destroy();
        };
        const timer = setTimeout(() => {
            timedOut = true;
            stop("SIGKILL");
        }, options.timeoutMs);
        const abort = () => {
            stop("SIGTERM");
            reject(options.signal?.reason);
        };
        if (options.signal?.aborted) {
            abort();
        }
        options.signal?.addEventListener("abort", abort, { once: true });
        child.on("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
        child.on("close", (code, signal) => {
            clearTimeout(timer);
            options.signal?.removeEventListener("abort", abort);
            resolve({ code, signal, stdout, stderr, timedOut });
        });
    });
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
