import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type * as ts from "typescript";
import { fileKey } from "./paths.ts";

/** A problem that stops the check before tsc can report on the files: exit code 2. */
export class SetupError extends Error {}

/** No tsconfig.json in a file's directory or any directory above it. */
export class NoTsconfigError extends SetupError {}

/** A package installed in a project's node_modules, with the script that runs it. */
export interface Tool {
    dir: string;
    version: string;
    bin: string;
}

export interface TypeScript {
    tool: Tool;
    /** The compiler API of TypeScript 5 and 6. TypeScript 7 has none. */
    api?: typeof ts;
}

export interface Project {
    /** Absolute path of the tsconfig. */
    config: string;
    typescript: TypeScript;
    options: ts.CompilerOptions;
    /** The root files the tsconfig selects through `files` and `include`. */
    roots: string[];
    references: string[];
    /** `file` in the form used to compare paths: lower case on case-insensitive file systems. */
    key(file: string): string;
    includes(file: string): boolean;
}

const load = createRequire(import.meta.url);

/**
 * The package `name` in the nearest node_modules at or above `from`. Never a global
 * installation: a project without its own copy gets an error, not someone else's version.
 */
export function findTool(name: string, bin: string, from: string): Tool | undefined {
    for (let dir = from; ; dir = path.dirname(dir)) {
        const manifest = path.join(dir, "node_modules", name, "package.json");
        if (existsSync(manifest)) {
            let pkg: { version?: unknown; bin?: string | Record<string, string> };
            try {
                pkg = JSON.parse(readFileSync(manifest, "utf8"));
            } catch (error) {
                throw new SetupError(`cannot read ${manifest}: ${(error as Error).message}`);
            }
            const script = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.[bin];
            if (typeof script !== "string") {
                throw new SetupError(`${manifest} does not declare a ${bin} executable`);
            }
            const root = path.dirname(manifest);
            return { dir: root, version: String(pkg.version), bin: path.resolve(root, script) };
        }
        if (path.dirname(dir) === dir) {
            return undefined;
        }
    }
}

const installations = new Map<string, TypeScript>();

/** The project's own TypeScript, as seen from the directory of a tsconfig. */
export function findTypeScript(from: string): TypeScript {
    const tool = findTool("typescript", "tsc", from);
    if (!tool) {
        throw new SetupError(
            `TypeScript is not installed in ${from} or any directory above it. Install it in the ` +
                "project (npm install --save-dev typescript); tscfiles never falls back to a global tsc.",
        );
    }
    const major = Number.parseInt(tool.version, 10);
    if (!(major >= 5 && major <= 7)) {
        throw new SetupError(
            `${tool.dir} is TypeScript ${tool.version}; tscfiles supports TypeScript 5 to 7.`,
        );
    }
    let found = installations.get(tool.dir);
    if (!found) {
        found = { tool, api: major < 7 ? load(tool.dir) : undefined };
        installations.set(tool.dir, found);
    }
    return found;
}

function isFile(file: string): boolean {
    return statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** What a tsconfig selects, as TypeScript reads it. */
interface Read {
    fileNames: string[];
    options: ts.CompilerOptions;
    /** Referenced projects, as written: a tsconfig file or a directory that holds one. */
    references: string[];
    caseSensitive: boolean;
}

/** The part of TypeScript 7's `typescript/unstable/sync` API that tscfiles uses. */
interface Server {
    parseConfigFile(file: string): { fileNames: string[]; options: ts.CompilerOptions };
    close(): void;
}

/** Reads tsconfig files with the TypeScript that sits next to each, and finds the one for a file. */
export class Projects {
    private readonly parsed = new Map<string, Project>();
    /** TypeScript 7 API servers, by package directory, until close(). */
    private readonly servers = new Map<string, Server>();
    private readonly vue: boolean;
    /** Where paths in tsconfig errors are shown relative to. */
    private readonly cwd: string;

    constructor(vue: boolean, cwd: string) {
        this.vue = vue;
        this.cwd = cwd;
    }

    /** Stops the TypeScript 7 processes that read tsconfig files. */
    close(): void {
        for (const server of this.servers.values()) {
            server.close();
        }
        this.servers.clear();
    }

    load(config: string): Project {
        let project = this.parsed.get(config);
        if (!project) {
            project = this.parse(config);
            this.parsed.set(config, project);
        }
        return project;
    }

    /**
     * The tsconfig that includes `file`: the nearest tsconfig.json above it, or a project it
     * references, or failing that one further up. A file that none of them includes is checked
     * with the nearest one; `included` is false then.
     */
    find(file: string): { project: Project; included: boolean } {
        let nearest: string | undefined;
        for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
            const config = path.join(dir, "tsconfig.json");
            if (isFile(config)) {
                const outer = nearest !== undefined;
                nearest ??= config;
                let project: Project | undefined;
                try {
                    project = this.search(config, file, new Set());
                } catch (error) {
                    // A tsconfig above the nearest one can belong to something else, such as a
                    // folder that holds several repositories; if it cannot be read, it is not
                    // the file's.
                    if (!(outer && error instanceof SetupError)) {
                        throw error;
                    }
                }
                if (project) {
                    return { project, included: true };
                }
            }
            if (path.dirname(dir) === dir) {
                break;
            }
        }
        if (!nearest) {
            throw new NoTsconfigError(
                `no tsconfig.json in ${path.dirname(file)} or any directory above it; ` +
                    "pass one with --project",
            );
        }
        return { project: this.load(nearest), included: false };
    }

    private search(config: string, file: string, seen: Set<string>): Project | undefined {
        if (seen.has(config)) {
            return undefined;
        }
        seen.add(config);
        const project = this.load(config);
        if (project.includes(file)) {
            return project;
        }
        for (const reference of project.references) {
            const found = isFile(reference) ? this.search(reference, file, seen) : undefined;
            if (found) {
                return found;
            }
        }
        return undefined;
    }

    private parse(config: string): Project {
        const typescript = findTypeScript(path.dirname(config));
        const { api } = typescript;
        const read = api ? this.readWithApi(api, config) : this.readNative(typescript.tool, config);
        const key = fileKey(read.caseSensitive);
        const roots = new Set(read.fileNames.map(key));
        return {
            config,
            typescript,
            options: read.options,
            roots: read.fileNames,
            references: read.references.map((ref) =>
                path.resolve(ref.endsWith(".json") ? ref : path.join(ref, "tsconfig.json")),
            ),
            key,
            includes: (file) => roots.has(key(file)),
        };
    }

    private readWithApi(api: typeof ts, config: string): Read {
        const problems: ts.Diagnostic[] = [];
        const host: ts.ParseConfigFileHost = {
            useCaseSensitiveFileNames: api.sys.useCaseSensitiveFileNames,
            readDirectory: api.sys.readDirectory,
            fileExists: api.sys.fileExists,
            readFile: api.sys.readFile,
            getCurrentDirectory: () => path.dirname(config),
            onUnRecoverableConfigFileDiagnostic: (diagnostic) => problems.push(diagnostic),
        };
        const extensions = this.vue
            ? [{ extension: ".vue", isMixedContent: true, scriptKind: api.ScriptKind.Deferred }]
            : undefined;
        const parsed = api.getParsedCommandLineOfConfigFile(
            config,
            undefined,
            host,
            undefined,
            undefined,
            extensions,
        );
        // 18002 and 18003 say that `files` or `include` select nothing, which does not matter
        // here: the temporary tsconfig lists the files itself.
        problems.push(
            ...(parsed?.errors ?? []).filter((d) => d.code !== 18002 && d.code !== 18003),
        );
        if (!parsed || problems.length > 0) {
            throw new SetupError(
                api
                    .formatDiagnostics(problems, {
                        getCanonicalFileName: (name) => name,
                        getCurrentDirectory: () => this.cwd,
                        getNewLine: () => "\n",
                    })
                    .trimEnd(),
            );
        }
        return {
            fileNames: parsed.fileNames,
            options: parsed.options,
            references: (parsed.projectReferences ?? []).map((ref) => ref.path),
            caseSensitive: api.sys.useCaseSensitiveFileNames,
        };
    }

    /**
     * TypeScript 7 has no compiler API in JavaScript. Its `typescript/unstable/sync` API, which
     * talks to the native compiler, lists a tsconfig's root files and options, and
     * `tsc --showConfig` its references. Neither reports errors in the tsconfig; tsc does when
     * it checks the files.
     */
    private readNative(tool: Tool, config: string): Read {
        if (this.vue) {
            throw new SetupError(
                `vue-tsc needs TypeScript 5 or 6, and ${tool.dir} is TypeScript ${tool.version}`,
            );
        }
        const dir = path.dirname(config);
        let server = this.servers.get(tool.dir);
        if (!server) {
            try {
                const manifest = JSON.parse(
                    readFileSync(path.join(tool.dir, "package.json"), "utf8"),
                );
                const { API } = load(path.resolve(tool.dir, manifest.exports["./unstable/sync"]));
                server = new API({ cwd: dir }) as Server;
            } catch (error) {
                throw new SetupError(
                    `cannot start the TypeScript ${tool.version} API in ${tool.dir}: ${(error as Error).message}`,
                );
            }
            this.servers.set(tool.dir, server);
        }
        let parsed: ReturnType<Server["parseConfigFile"]>;
        try {
            parsed = server.parseConfigFile(config);
        } catch (error) {
            throw new SetupError(`TypeScript cannot read ${config}: ${(error as Error).message}`);
        }
        const shown = spawnSync(process.execPath, [tool.bin, "--showConfig", "-p", config], {
            cwd: dir,
            env: { ...process.env, PWD: dir },
            encoding: "utf8",
            timeout: 60_000,
            // The output lists every root file: about 1 MiB, the default limit, per 20,000.
            maxBuffer: 256 * 1024 * 1024,
        });
        let references: { path: string }[] | undefined;
        try {
            references = JSON.parse(shown.stdout).references;
        } catch {
            const output = `${shown.stdout ?? ""}${shown.stderr ?? ""}`.trim();
            throw new SetupError(
                `tsc --showConfig -p ${config} failed: ${output || shown.error?.message}`,
            );
        }
        // TypeScript itself checks file names this way.
        const swapped = config.replace(/\w/g, (c) =>
            c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase(),
        );
        return {
            fileNames: parsed.fileNames,
            options: parsed.options,
            references: (references ?? []).map((ref) => path.resolve(dir, ref.path)),
            caseSensitive: !existsSync(swapped),
        };
    }
}
