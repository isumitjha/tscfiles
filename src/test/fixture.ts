import {
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, expect } from "vitest";
import { main } from "../main.ts";

export const ROOT = path.resolve(import.meta.dirname, "../..");
export const VERSION: string = JSON.parse(
    readFileSync(path.join(ROOT, "package.json"), "utf8"),
).version;

/** The TypeScript versions every behaviour is tested against, installed as devDependencies. */
export const TYPESCRIPT = {
    "5.0": path.join(ROOT, "node_modules", "typescript-5.0"),
    "5.9": path.join(ROOT, "node_modules", "typescript-5"),
    "6.0": path.join(ROOT, "node_modules", "typescript"),
    "7.0": path.join(ROOT, "node_modules", "typescript-7"),
};
export type Version = keyof typeof TYPESCRIPT;
export const VERSIONS = Object.keys(TYPESCRIPT) as Version[];

/** The exact version installed for `version`, such as 5.9.3. */
export function installed(version: Version): string {
    return JSON.parse(readFileSync(path.join(TYPESCRIPT[version], "package.json"), "utf8")).version;
}

/** Compiler options that mean the same in TypeScript 5 and 6, whose defaults differ. */
export const OPTIONS = {
    strict: true,
    target: "es2022",
    module: "esnext",
    moduleResolution: "bundler",
    skipLibCheck: true,
    types: [],
};

export function tsconfig(config: object = {}): string {
    const { compilerOptions = {}, ...rest } = config as { compilerOptions?: object };
    return JSON.stringify({ compilerOptions: { ...OPTIONS, ...compilerOptions }, ...rest });
}

const made: string[] = [];
afterEach(() => {
    for (const dir of made.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

/** A project in a new temporary directory, with `typescript` linked into its node_modules. */
export function fixture(files: Record<string, string>, typescript: Version | null = "6.0"): string {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "tscfiles-test-")));
    made.push(dir);
    write(dir, files);
    if (typescript) {
        link(dir, "node_modules/typescript", TYPESCRIPT[typescript]);
    }
    return dir;
}

export function write(dir: string, files: Record<string, string>): void {
    for (const [name, content] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        writeFileSync(path.join(dir, name), content);
    }
}

export function link(dir: string, name: string, target: string): void {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    symlinkSync(target, path.join(dir, name), "junction");
}

/**
 * A stand-in for the typescript package: the real TypeScript API (version 5.9), but `tsc` runs
 * `script`, a CommonJS program. `TSC` in the script is the path of the real tsc.
 */
export function fakeTypeScript(dir: string, script: string, version = "5.9.3"): void {
    const real = TYPESCRIPT["5.9"];
    write(dir, {
        "node_modules/typescript/package.json": JSON.stringify({
            name: "typescript",
            version,
            main: "api.cjs",
            bin: { tsc: "tsc.cjs" },
        }),
        "node_modules/typescript/api.cjs": `module.exports = require(${JSON.stringify(path.join(real, "lib", "typescript.js"))});\n`,
        "node_modules/typescript/tsc.cjs": `const TSC = ${JSON.stringify(path.join(real, "lib", "tsc.js"))};\n${script}\n`,
    });
}

/** Runs tscfiles in-process with `cwd` as the working directory. */
export async function tscfiles(cwd: string, ...args: string[]) {
    let stdout = "";
    let stderr = "";
    const code = await main(args, {
        cwd,
        stdout: (text) => {
            stdout += text;
        },
        stderr: (text) => {
            stderr += text;
        },
    });
    return { code, stdout, stderr };
}

/** Waits up to ten seconds for `condition`. */
export async function until(condition: () => boolean): Promise<void> {
    for (let i = 0; i < 200 && !condition(); i++) {
        await sleep(50);
    }
    expect(condition()).toBe(true);
}

export function alive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** Every file in `dir` outside node_modules, with its contents. */
export function snapshot(dir: string): Record<string, string> {
    const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(
        (entry) => entry.isFile() && !path.relative(dir, entry.parentPath).includes("node_modules"),
    );
    return Object.fromEntries(
        files.map((entry) => {
            const file = path.join(entry.parentPath, entry.name);
            return [path.relative(dir, file), readFileSync(file, "utf8")];
        }),
    );
}

/** Temporary directories tscfiles left anywhere in `dir`. */
export function leftovers(dir: string): string[] {
    return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(
        (name) => path.basename(name).startsWith(".tscfiles-") && !name.includes("node_modules"),
    );
}
