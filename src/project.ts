import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type * as ts from "typescript";
import { fileKey } from "./paths.ts";

/** A problem that stops the check before tsc can report on the files: exit code 2. */
export class SetupError extends Error {}

/** A package installed in a project's node_modules, with the script that runs it. */
export interface Tool {
    dir: string;
    version: string;
    bin: string;
}

export interface TypeScript {
    tool: Tool;
    api: typeof ts;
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
    if (major !== 5 && major !== 6) {
        throw new SetupError(
            `${tool.dir} is TypeScript ${tool.version}; tscfiles supports TypeScript 5 and 6.`,
        );
    }
    let found = installations.get(tool.dir);
    if (!found) {
        found = { tool, api: load(tool.dir) };
        installations.set(tool.dir, found);
    }
    return found;
}

function isFile(file: string): boolean {
    return statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** Reads tsconfig files with the TypeScript that sits next to each, and finds the one for a file. */
export class Projects {
    private readonly parsed = new Map<string, Project>();
    private readonly vue: boolean;
    /** Where paths in tsconfig errors are shown relative to. */
    private readonly cwd: string;

    constructor(vue: boolean, cwd: string) {
        this.vue = vue;
        this.cwd = cwd;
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
            throw new SetupError(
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
        const key = fileKey(api.sys.useCaseSensitiveFileNames);
        const roots = new Set(parsed.fileNames.map(key));
        return {
            config,
            typescript,
            options: parsed.options,
            roots: parsed.fileNames,
            references: (parsed.projectReferences ?? []).map(({ path: ref }) =>
                path.resolve(ref.endsWith(".json") ? ref : path.join(ref, "tsconfig.json")),
            ),
            key,
            includes: (file) => roots.has(key(file)),
        };
    }
}
