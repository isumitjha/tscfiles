import { chmodSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    alive,
    fakeTypeScript,
    fixture,
    installed,
    leftovers,
    link,
    ROOT,
    snapshot,
    TYPESCRIPT,
    tscfiles,
    tsconfig,
    until,
    VERSION,
    VERSIONS,
} from "./test/fixture.ts";

const BAD = "export const bad: number = 'not a number';\n";
const GOOD = "export const good: number = 1;\n";
const TS2322 = "error TS2322: Type 'string' is not assignable to type 'number'.";
// biome-ignore lint/suspicious/noTemplateCurlyInString: TypeScript's placeholder, not a template
const CONFIG_DIR = "${configDir}";

describe.each(VERSIONS)("with TypeScript %s", (version) => {
    // ${configDir} and isolatedDeclarations arrived in TypeScript 5.5.
    const since55 = version !== "5.0";

    it("reports an error in a given file and exits 1", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "src/bad.ts": BAD }, version);
        const result = await tscfiles(dir, "src/bad.ts");
        expect(result).toEqual({
            code: 1,
            stdout: `src/bad.ts(1,14): ${TS2322}\n\nFound 1 error.\n`,
            stderr: "",
        });
        expect(leftovers(dir)).toEqual([]);
    });

    it("prints nothing and exits 0 for a file without errors", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "src/good.ts": GOOD }, version);
        expect(await tscfiles(dir, "src/good.ts")).toEqual({ code: 0, stdout: "", stderr: "" });
    });

    it("reports only the files that have errors", async () => {
        const dir = fixture(
            { "tsconfig.json": tsconfig(), "src/bad.ts": BAD, "src/good.ts": GOOD },
            version,
        );
        const { code, stdout } = await tscfiles(dir, "src/good.ts", "src/bad.ts");
        expect(code).toBe(1);
        expect(stdout).toBe(`src/bad.ts(1,14): ${TS2322}\n\nFound 1 error.\n`);
    });

    it("hides errors in imported files unless --all is given", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig(),
                "src/main.ts": "import { bad } from './bad';\nexport const n: number = bad;\n",
                "src/bad.ts": BAD,
            },
            version,
        );
        expect(await tscfiles(dir, "src/main.ts")).toEqual({
            code: 0,
            stdout: "1 error in other files was not reported; --all shows them.\n",
            stderr: "",
        });
        const all = await tscfiles(dir, "--all", "src/main.ts");
        expect(all.code).toBe(1);
        expect(all.stdout).toBe(`src/bad.ts(1,14): ${TS2322}\n\nFound 1 error.\n`);
    });

    it("does not check project files that the given files do not import", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({ include: ["src"] }),
                "src/good.ts": GOOD,
                "src/bad.ts": BAD,
            },
            version,
        );
        expect(await tscfiles(dir, "--all", "src/good.ts")).toEqual({
            code: 0,
            stdout: "",
            stderr: "",
        });
    });

    it("applies options from every tsconfig in the extends chain", async () => {
        const dir = fixture(
            {
                "config/base.json": JSON.stringify({
                    compilerOptions: { noUnusedLocals: true, paths: { "~/*": ["../lib/*"] } },
                }),
                "config/strict.json": JSON.stringify({ extends: "./base.json" }),
                "tsconfig.json": tsconfig({ extends: "./config/strict.json" }),
                "src/a.ts": "import { x } from '~/x';\nconst unused = x;\nexport {};\n",
                "lib/x.ts": "export const x = 1;\n",
            },
            version,
        );
        const { code, stdout } = await tscfiles(dir, "src/a.ts");
        expect(code).toBe(1);
        expect(stdout).toBe(
            "src/a.ts(2,7): error TS6133: 'unused' is declared but its value is never read.\n\nFound 1 error.\n",
        );
    });

    it.skipIf(!since55)(`resolves ${CONFIG_DIR} against the project's tsconfig`, async () => {
        const dir = fixture(
            {
                "config/base.json": JSON.stringify({
                    compilerOptions: {
                        paths: { "#/*": [`${CONFIG_DIR}/lib/*`] },
                        typeRoots: [`${CONFIG_DIR}/types`],
                        rootDirs: [`${CONFIG_DIR}/src`, `${CONFIG_DIR}/generated`],
                        rootDir: CONFIG_DIR,
                    },
                }),
                "tsconfig.json": tsconfig({
                    extends: "./config/base.json",
                    compilerOptions: { types: ["build"] },
                    include: ["src"],
                }),
                "types/build/index.d.ts": "declare const BUILD_ID: string;\n",
                "generated/schema.ts": "export const schema = 1;\n",
                "lib/x.ts": "export const x = 1;\n",
                "src/a.ts":
                    "import { x } from '#/x';\nimport { schema } from './schema';\nexport const n: number = x + schema;\nexport const id: string = BUILD_ID;\n",
            },
            version,
        );
        expect(await tscfiles(dir, "src/a.ts")).toEqual({ code: 0, stdout: "", stderr: "" });
    });

    // ${configDir} needs TypeScript 5.5; TypeScript 6 deprecates baseUrl and 7 removes it.
    it.skipIf(!since55 || version === "7.0")(
        `resolves imports through a baseUrl set with ${CONFIG_DIR}`,
        async () => {
            const dir = fixture(
                {
                    "config/base.json": JSON.stringify({
                        compilerOptions: {
                            baseUrl: `${CONFIG_DIR}/src`,
                            paths: { "@/*": ["./*"] },
                            ...(version === "6.0" ? { ignoreDeprecations: "6.0" } : {}),
                        },
                    }),
                    "tsconfig.json": tsconfig({ extends: "./config/base.json", include: ["src"] }),
                    "src/lib/y.ts": "export const y = 1;\n",
                    "src/app/a.ts":
                        "import { y } from 'lib/y';\nimport { y as z } from '@/lib/y';\nexport const n: number = y + z;\n",
                },
                version,
            );
            expect(await tscfiles(dir, "src/app/a.ts")).toEqual({
                code: 0,
                stdout: "",
                stderr: "",
            });
        },
    );

    it("finds relative entries in `types` from the project's tsconfig", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({
                    compilerOptions: { types: ["./typings/env"] },
                    include: ["src"],
                }),
                "typings/env.d.ts": "declare const ENV_NAME: string;\n",
                "src/a.ts": "export const env: string = ENV_NAME;\n",
            },
            version,
        );
        expect(await tscfiles(dir, "src/a.ts")).toEqual({ code: 0, stdout: "", stderr: "" });
    });

    it("resolves path aliases relative to the tsconfig that declares them", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({
                    compilerOptions: {
                        paths: { "@/*": ["./src/*"], "~utils": ["./src/util/index.ts"] },
                    },
                }),
                "src/util/index.ts": "export const one = 1;\n",
                "src/app/main.ts":
                    "import { one } from '@/util/index';\nimport { one as two } from '~utils';\nexport const n: number = one + two;\n",
            },
            version,
        );
        expect(await tscfiles(dir, "src/app/main.ts")).toEqual({ code: 0, stdout: "", stderr: "" });
    });

    it("keeps global declaration files that the tsconfig includes", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({ include: ["src", "types"] }),
                "types/assets.d.ts":
                    "declare module '*.svg' { const url: string; export default url; }\n",
                "src/globals.d.ts": "declare const __APP_VERSION__: string;\n",
                "src/main.ts":
                    "import logo from './logo.svg';\nexport const label: string = logo + __APP_VERSION__;\n",
            },
            version,
        );
        expect(await tscfiles(dir, "src/main.ts")).toEqual({ code: 0, stdout: "", stderr: "" });
    });

    it("does not add declaration files that the tsconfig excludes", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({ include: ["src"], exclude: ["src/legacy"] }),
                "src/legacy/globals.d.ts": "declare const LEGACY: string;\n",
                "src/main.ts": "export const label: string = LEGACY;\n",
            },
            version,
        );
        const { code, stdout } = await tscfiles(dir, "src/main.ts");
        expect(code).toBe(1);
        expect(stdout).toContain("src/main.ts(1,30): error TS2304: Cannot find name 'LEGACY'.");
    });

    it("finds packages listed in `types` from the project, not from a temporary directory", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({ compilerOptions: { types: ["node"] } }),
                "src/main.ts": "export const cwd: string = process.cwd();\n",
            },
            version,
        );
        link(dir, "node_modules/@types/node", path.join(ROOT, "node_modules", "@types", "node"));
        expect(await tscfiles(dir, "src/main.ts")).toEqual({ code: 0, stdout: "", stderr: "" });
    });

    it("checks each file with the nearest tsconfig in a monorepo", async () => {
        const loose = JSON.stringify({
            compilerOptions: { strict: false, noImplicitAny: false, skipLibCheck: true, types: [] },
        });
        const dir = fixture(
            {
                "packages/strict/tsconfig.json": tsconfig(),
                "packages/strict/src/a.ts": "export function f(x) { return x; }\n",
                "packages/loose/tsconfig.json": loose,
                "packages/loose/src/a.ts": "export function f(x) { return x; }\n",
            },
            version,
        );
        const { code, stdout } = await tscfiles(
            dir,
            "--json",
            "packages/strict/src/a.ts",
            "packages/loose/src/a.ts",
        );
        expect(code).toBe(1);
        const report = JSON.parse(stdout);
        expect(report.diagnostics).toEqual([
            {
                file: path.join("packages", "strict", "src", "a.ts"),
                line: 1,
                column: 19,
                category: "error",
                code: 7006,
                message: "Parameter 'x' implicitly has an 'any' type.",
            },
        ]);
        expect(report.projects).toEqual([
            {
                tsconfig: path.join("packages", "strict", "tsconfig.json"),
                typescript: installed(version),
                files: [path.join("packages", "strict", "src", "a.ts")],
            },
            {
                tsconfig: path.join("packages", "loose", "tsconfig.json"),
                typescript: installed(version),
                files: [path.join("packages", "loose", "src", "a.ts")],
            },
        ]);
    });

    it("looks further up when the nearest tsconfig does not include the file", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({ include: ["packages/*/test"] }),
                "packages/a/tsconfig.json": tsconfig({
                    compilerOptions: { noUnusedLocals: true },
                    include: ["src"],
                }),
                "packages/a/src/a.ts": "const unused = 1;\nexport {};\n",
                "packages/a/test/a.test.ts": "const unused = 1;\nexport {};\n",
            },
            version,
        );
        const result = await tscfiles(
            dir,
            "--json",
            "packages/a/src/a.ts",
            "packages/a/test/a.test.ts",
        );
        expect(result.stderr).toBe("");
        const report = JSON.parse(result.stdout);
        expect(report.projects.map((p: { tsconfig: string }) => p.tsconfig)).toEqual([
            path.join("packages", "a", "tsconfig.json"),
            "tsconfig.json",
        ]);
        expect(report.diagnostics.map((d: { file: string }) => d.file)).toEqual([
            path.join("packages", "a", "src", "a.ts"),
        ]);
    });

    it("follows project references to the tsconfig that includes the file", async () => {
        const dir = fixture(
            {
                "tsconfig.json": JSON.stringify({
                    files: [],
                    references: [{ path: "./tsconfig.app.json" }, { path: "./tsconfig.node.json" }],
                }),
                "tsconfig.app.json": tsconfig({
                    compilerOptions: { composite: true, jsx: "preserve" },
                    include: ["src"],
                }),
                "tsconfig.node.json": tsconfig({
                    compilerOptions: { composite: true },
                    include: ["vite.config.ts"],
                }),
                "src/jsx.d.ts":
                    "declare namespace JSX { interface IntrinsicElements { div: {} } }\n",
                "src/App.tsx": "export const App = () => <div />;\n",
                "vite.config.ts": GOOD,
            },
            version,
        );
        const { code, stdout } = await tscfiles(dir, "--json", "src/App.tsx", "vite.config.ts");
        expect(JSON.parse(stdout).projects).toEqual([
            expect.objectContaining({
                tsconfig: "tsconfig.app.json",
                files: [path.join("src", "App.tsx")],
            }),
            expect.objectContaining({ tsconfig: "tsconfig.node.json", files: ["vite.config.ts"] }),
        ]);
        expect(code).toBe(0);
    });

    it("checks imports from a referenced project against neither project's rootDir", async () => {
        const layout = { composite: true, rootDir: "src", outDir: "dist" };
        const dir = fixture(
            {
                "core/tsconfig.json": tsconfig({ compilerOptions: layout, include: ["src"] }),
                "core/src/index.ts": "export const core = 1;\n",
                "app/tsconfig.json": tsconfig({
                    compilerOptions: layout,
                    include: ["src"],
                    references: [{ path: "../core" }],
                }),
                "app/src/main.ts":
                    "import { core } from '../../core/src/index';\nexport const n: number = core;\n",
            },
            version,
        );
        expect(await tscfiles(dir, "app/src/main.ts")).toEqual({ code: 0, stdout: "", stderr: "" });
    });

    it("reports an import outside rootDir as tsc -p does", async () => {
        const dir = fixture(
            {
                "app/tsconfig.json": tsconfig({
                    compilerOptions: { rootDir: "src", outDir: "dist" },
                    include: ["src"],
                }),
                "app/src/main.ts":
                    "import { s } from '../../shared/s';\nexport const n: number = s;\n",
                "shared/s.ts": "export const s = 1;\n",
            },
            version,
        );
        const { code, stdout } = await tscfiles(dir, "app/src/main.ts");
        expect(code).toBe(1);
        expect(stdout).toContain(
            `${path.join("app", "src", "main.ts")}(1,19): error TS6059: File '${path.join(dir, "shared", "s.ts")}' is not under 'rootDir'`,
        );
    });

    it("writes no build output and changes no file of the project", async () => {
        const dir = fixture(
            {
                "incremental/tsconfig.json": tsconfig({
                    compilerOptions: {
                        incremental: true,
                        tsBuildInfoFile: "cache/build.tsbuildinfo",
                        outDir: "dist",
                        declaration: true,
                        declarationDir: "types",
                        emitDeclarationOnly: true,
                        declarationMap: true,
                        mapRoot: "maps",
                        sourceRoot: "sources",
                    },
                    include: ["src"],
                }),
                "composite/tsconfig.json": tsconfig({
                    compilerOptions: {
                        composite: true,
                        outDir: "dist",
                        rootDir: "src",
                        declarationDir: "types",
                        tsBuildInfoFile: "cache/build.tsbuildinfo",
                    },
                    include: ["src"],
                }),
                "incremental/src/main.ts":
                    "import { one } from './one';\nexport const two: number = one + 1;\n",
                "incremental/src/one.ts": "export const one: number = 1;\n",
                "composite/src/main.ts":
                    "import { one } from './one';\nexport const two: number = one + 1;\n",
                "composite/src/one.ts": "export const one: number = 1;\n",
            },
            version,
        );
        const before = snapshot(dir);
        const result = await tscfiles(dir, "incremental/src/main.ts", "composite/src/main.ts");
        expect(result).toEqual({ code: 0, stdout: "", stderr: "" });
        expect(snapshot(dir)).toEqual(before);
    });

    it.skipIf(!since55)(
        "reports what isolatedDeclarations requires in a composite project",
        async () => {
            const dir = fixture(
                {
                    "tsconfig.json": tsconfig({
                        compilerOptions: { composite: true, isolatedDeclarations: true },
                    }),
                    "src/main.ts": "export const x = [1].map((n) => n);\n",
                },
                version,
            );
            const { code, stdout } = await tscfiles(dir, "src/main.ts");
            expect(code).toBe(1);
            expect(stdout).toMatch(/^src\/main\.ts\(1,14\): error TS9010: /);
        },
    );

    it("prints paths relative to the working directory", async () => {
        const dir = fixture(
            { "app/tsconfig.json": tsconfig(), "app/src/bad.ts": BAD, "docs/readme.txt": "" },
            version,
        );
        const { stdout } = await tscfiles(path.join(dir, "docs"), "../app/src/bad.ts");
        expect(stdout).toContain(`${path.join("..", "app", "src", "bad.ts")}(1,14): ${TS2322}`);
    });

    it("checks file names with spaces and leading dashes", async () => {
        const dir = fixture(
            { "tsconfig.json": tsconfig(), "src/my file.ts": BAD, "src/-dash.ts": BAD },
            version,
        );
        const src = path.join(dir, "src");
        // Without --, a leading dash is an option, and tscfiles refuses it rather than pass it on.
        const refused = await tscfiles(src, "my file.ts", "-dash.ts");
        expect(refused.code).toBe(2);
        expect(refused.stderr).toContain("Unknown option '-d'");
        const result = await tscfiles(src, "--", "my file.ts", "-dash.ts");
        expect(result.code).toBe(1);
        expect(result.stdout).toBe(
            `-dash.ts(1,14): ${TS2322}\nmy file.ts(1,14): ${TS2322}\n\nFound 2 errors.\n`,
        );
    });

    it("attributes an error to a file whose name starts with a space", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig(),
                "aaa/x.ts": BAD,
                "src/ b.ts": "import '../aaa/x';\nexport const s: string = 1;\n",
            },
            version,
        );
        const { code, stdout } = await tscfiles(dir, "src/ b.ts");
        expect(code).toBe(1);
        expect(stdout).toContain(
            `${path.join("src", " b.ts")}(2,14): error TS2322: Type 'number' is not assignable to type 'string'.`,
        );
    });

    it.skipIf(process.platform === "win32")(
        "checks a file reached through a symlink with the tsconfig around the link",
        async () => {
            const dir = fixture(
                {
                    "app/tsconfig.json": tsconfig({ include: ["src"] }),
                    "app/src/index.ts": GOOD,
                    "shared/util.ts": "export function f(x) { return x; }\n",
                },
                version,
            );
            symlinkSync(path.join("..", "..", "shared"), path.join(dir, "app", "src", "shared"));
            const { code, stdout } = await tscfiles(dir, "app/src/shared/util.ts");
            expect(code).toBe(1);
            expect(stdout).toContain(
                `${path.join("app", "src", "shared", "util.ts")}(1,19): error TS7006: `,
            );
        },
    );

    it.skipIf(process.platform === "win32")(
        "checks a project whose directory is reached through a symlink",
        async () => {
            const dir = fixture(
                { "packages/app/tsconfig.json": tsconfig(), "packages/app/src/bad.ts": BAD },
                version,
            );
            symlinkSync(path.join("packages", "app"), path.join(dir, "app"));
            const { code, stdout } = await tscfiles(dir, "app/src/bad.ts");
            expect(code).toBe(1);
            expect(stdout).toBe(
                `${path.join("app", "src", "bad.ts")}(1,14): ${TS2322}\n\nFound 1 error.\n`,
            );
        },
    );

    it.skipIf(process.platform === "linux")(
        "uses the case stored on disk for a file given in another case",
        async () => {
            const dir = fixture(
                {
                    "tsconfig.json": tsconfig(),
                    "src/One.ts": "export const one = 1;\n",
                    "src/b.ts": "import { one } from './One';\nexport const n: number = one;\n",
                },
                version,
            );
            expect(await tscfiles(dir, "src/one.ts", "src/b.ts")).toEqual({
                code: 0,
                stdout: "",
                stderr: "",
            });
        },
    );

    it("passes over a tsconfig further up that cannot be read", async () => {
        const dir = fixture(
            {
                "tsconfig.json": "{ this is not a project of ours",
                "repo/tsconfig.json": tsconfig({ include: ["src"] }),
                "repo/scripts/bad.ts": BAD,
            },
            null,
        );
        link(dir, "repo/node_modules/typescript", TYPESCRIPT[version]);
        const result = await tscfiles(dir, "repo/scripts/bad.ts");
        expect(result.code).toBe(1);
        expect(result.stderr).toBe(
            `tscfiles: warning: no tsconfig includes ${path.join("repo", "scripts", "bad.ts")}; ` +
                `checking it with ${path.join("repo", "tsconfig.json")}\n`,
        );
    });

    it("counts an error in a file that two tsconfigs import once", async () => {
        const importer = "import { bad } from '../../shared/bad';\nexport const n: number = bad;\n";
        const dir = fixture(
            {
                "a/tsconfig.json": tsconfig(),
                "b/tsconfig.json": tsconfig(),
                "a/src/main.ts": importer,
                "b/src/main.ts": importer,
                "shared/bad.ts": BAD,
            },
            version,
        );
        const result = await tscfiles(dir, "--json", "a/src/main.ts", "b/src/main.ts");
        expect(JSON.parse(result.stdout)).toMatchObject({ diagnostics: [], hidden: 1 });
    });

    it("checks a file given twice once", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "src/bad.ts": BAD }, version);
        const { stdout } = await tscfiles(dir, "src/bad.ts", "./src/../src/bad.ts");
        expect(stdout).toBe(`src/bad.ts(1,14): ${TS2322}\n\nFound 1 error.\n`);
    });

    it("warns about a file that no tsconfig includes and checks it with the nearest one", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({ include: ["src"] }),
                "scripts/bad.ts": BAD,
            },
            version,
        );
        const result = await tscfiles(dir, "scripts/bad.ts");
        expect(result.stderr).toBe(
            `tscfiles: warning: no tsconfig includes ${path.join("scripts", "bad.ts")}; checking it with tsconfig.json\n`,
        );
        expect(result.code).toBe(1);
    });

    it("uses the tsconfig given with --project for every file", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({ compilerOptions: { noUnusedLocals: false } }),
                "tsconfig.strict.json": tsconfig({ compilerOptions: { noUnusedLocals: true } }),
                "src/a.ts": "const unused = 1;\nexport {};\n",
            },
            version,
        );
        expect((await tscfiles(dir, "src/a.ts")).code).toBe(0);
        const result = await tscfiles(dir, "-p", "tsconfig.strict.json", "--json", "src/a.ts");
        expect(result.code).toBe(1);
        expect(JSON.parse(result.stdout).projects[0].tsconfig).toBe("tsconfig.strict.json");
        expect((await tscfiles(dir, "--project", ".", "src/a.ts")).code).toBe(0);
    });

    it("reports option errors from the project's tsconfig", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({ compilerOptions: { declarationMap: true } }),
                "src/good.ts": GOOD,
            },
            version,
        );
        const { code, stdout } = await tscfiles(dir, "src/good.ts");
        expect(code).toBe(1);
        expect(stdout).toContain("error TS5069: Option 'declarationMap' cannot be specified ");
    });

    it("stops following project references that form a cycle or are missing", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({
                    include: ["src"],
                    references: [{ path: "./missing" }, { path: "./b" }],
                }),
                "b/tsconfig.json": tsconfig({ include: ["src"], references: [{ path: ".." }] }),
                "scripts/good.ts": GOOD,
            },
            version,
        );
        const result = await tscfiles(dir, "scripts/good.ts");
        expect(result.code).toBe(0);
        expect(result.stderr).toContain("no tsconfig includes");
    });

    it.skipIf(version !== "7.0")(
        "reads a tsconfig whose --showConfig output is large",
        async () => {
            // About 1.2 MiB of `paths` targets, as --showConfig prints them back.
            const targets = Array.from(
                { length: 2000 },
                (_, i) => `./gen/${"x".repeat(600)}${i}/*`,
            );
            const dir = fixture(
                {
                    "tsconfig.json": tsconfig({
                        compilerOptions: { paths: { "never/*": targets } },
                    }),
                    "src/good.ts": GOOD,
                },
                version,
            );
            expect(await tscfiles(dir, "src/good.ts")).toEqual({ code: 0, stdout: "", stderr: "" });
        },
    );

    it("reports a tsconfig that does not parse", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({ compilerOptions: { notAnOption: true } }),
                "src/good.ts": GOOD,
            },
            version,
        );
        const result = await tscfiles(dir, "src/good.ts");
        const error = "error TS5023: Unknown compiler option 'notAnOption'.";
        if (version === "7.0") {
            // TypeScript 7 reads tsconfig files without complaint; tsc reports the error.
            expect(result.code).toBe(1);
            expect(result.stdout).toMatch(new RegExp(`^tsconfig\\.json\\(1,\\d+\\): ${error}`));
        } else {
            expect(result.code).toBe(2);
            expect(result.stderr).toContain(error);
        }
    });

    it("attributes errors when PWD reaches the project through a symlink", async () => {
        // The link sits higher up than the project, so a path relative to one is wrong from the other.
        const dir = fixture(
            { "packages/app/tsconfig.json": tsconfig(), "packages/app/src/bad.ts": BAD },
            version,
        );
        const alias = path.join(dir, "app");
        symlinkSync(path.join(dir, "packages", "app"), alias, "junction");
        const pwd = process.env.PWD;
        process.env.PWD = alias;
        try {
            expect(await tscfiles(alias, "src/bad.ts")).toEqual({
                code: 1,
                stdout: `src/bad.ts(1,14): ${TS2322}\n\nFound 1 error.\n`,
                stderr: "",
            });
        } finally {
            process.env.PWD = pwd;
        }
    });

    it("prints JSON with every diagnostic field", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig(),
                "src/main.ts": "import { bad } from './bad';\nexport const s: string = bad;\n",
                "src/bad.ts": BAD,
            },
            version,
        );
        const result = await tscfiles(dir, "--json", "src/main.ts");
        expect(result.code).toBe(1);
        expect(JSON.parse(result.stdout)).toEqual({
            diagnostics: [
                {
                    file: path.join("src", "main.ts"),
                    line: 2,
                    column: 14,
                    category: "error",
                    code: 2322,
                    message: "Type 'number' is not assignable to type 'string'.",
                },
            ],
            hidden: 1,
            ignored: 0,
            projects: [
                {
                    tsconfig: "tsconfig.json",
                    typescript: installed(version),
                    files: [path.join("src", "main.ts")],
                },
            ],
        });
    });
});

describe("--ignore", () => {
    const UNUSED = "const unused = 1;\nexport {};\n";
    const strict = tsconfig({ compilerOptions: { noUnusedLocals: true } });

    it("drops errors with the given codes and says how many", async () => {
        const dir = fixture({ "tsconfig.json": strict, "a.ts": UNUSED, "b.ts": BAD });
        expect(await tscfiles(dir, "--ignore", "TS6133", "a.ts")).toEqual({
            code: 0,
            stdout: "1 error with a code passed to --ignore was not reported.\n",
            stderr: "",
        });
        expect(await tscfiles(dir, "--ignore", "TS6133", "a.ts", "b.ts")).toEqual({
            code: 1,
            stdout:
                `b.ts(1,14): ${TS2322}\n\n` +
                "Found 1 error. 1 error with a code passed to --ignore was not reported.\n",
            stderr: "",
        });
    });

    it("takes codes with or without TS, repeated or separated by commas", async () => {
        const dir = fixture({ "tsconfig.json": strict, "a.ts": UNUSED, "b.ts": BAD });
        for (const args of [
            ["--ignore", "ts6133", "--ignore", "2322"],
            ["--ignore", "TS6133,TS2322"],
            ["--ignore=6133, 2322"],
        ]) {
            const result = await tscfiles(dir, "--json", ...args, "a.ts", "b.ts");
            expect(result.code).toBe(0);
            expect(JSON.parse(result.stdout)).toMatchObject({ diagnostics: [], ignored: 2 });
        }
    });

    it("leaves errors in imported files out of both counts", async () => {
        const dir = fixture({
            "tsconfig.json": strict,
            "main.ts": "import { bad } from './bad';\nexport const n: number = bad;\n",
            "bad.ts": BAD,
        });
        expect(await tscfiles(dir, "--ignore", "TS2322", "main.ts")).toEqual({
            code: 0,
            stdout: "",
            stderr: "",
        });
        const all = await tscfiles(dir, "--ignore", "TS2322", "--all", "--json", "main.ts");
        expect(JSON.parse(all.stdout)).toMatchObject({ diagnostics: [], hidden: 0, ignored: 1 });
    });

    it("exits 2 for something that is not an error code", async () => {
        const dir = fixture({ "tsconfig.json": strict, "a.ts": UNUSED });
        for (const code of ["TS61x3", "", "TS"]) {
            const result = await tscfiles(dir, "--ignore", code, "a.ts");
            expect(result).toEqual({
                code: 2,
                stdout: "",
                stderr: `tscfiles: --ignore needs error codes such as TS6133, not '${code}'\n`,
            });
        }
    });
});

describe("setup errors exit 2", () => {
    it("without files, with an unknown option or with a bad timeout", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD });
        const cases = [
            [],
            ["--nope", "a.ts"],
            ["-x"],
            ["--timeout", "0", "a.ts"],
            ["--timeout", "Infinity", "a.ts"],
            ["--timeout", "soon", "a.ts"],
            ["--project"],
        ];
        for (const args of cases) {
            const result = await tscfiles(dir, ...args);
            expect(result.code).toBe(2);
            expect(result.stdout).toBe("");
            expect(result.stderr).toMatch(/^tscfiles: /);
        }
    });

    it("when a file name has a line break", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig() });
        expect(await tscfiles(dir, "a\nb.ts")).toEqual({
            code: 2,
            stdout: "",
            stderr: 'tscfiles: "a\\nb.ts": file names with line breaks are not supported\n',
        });
    });

    it("when a file is missing or is a directory", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "src/a.ts": GOOD });
        const result = await tscfiles(dir, "src/a.ts", "missing.ts", "src");
        expect(result).toEqual({
            code: 2,
            stdout: "",
            stderr: "tscfiles: missing.ts: no such file\nsrc: not a file\n",
        });
    });

    it("when no tsconfig.json is found", async () => {
        const dir = fixture({ "a.ts": GOOD });
        const result = await tscfiles(dir, "a.ts");
        expect(result.code).toBe(2);
        expect(result.stderr).toContain("no tsconfig.json in");
        expect((await tscfiles(dir, "-p", "nope.json", "a.ts")).stderr).toBe(
            "tscfiles: --project nope.json: no such file\n",
        );
    });

    it("when the project has no TypeScript of its own", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD }, null);
        const result = await tscfiles(dir, "a.ts");
        expect(result.code).toBe(2);
        expect(result.stderr).toContain("TypeScript is not installed in");
    });

    it("when the typescript package cannot be read", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig(),
                "a.ts": GOOD,
                "node_modules/typescript/package.json": "{ not json",
            },
            null,
        );
        const result = await tscfiles(dir, "a.ts");
        expect(result.code).toBe(2);
        expect(result.stderr).toMatch(/^tscfiles: cannot read .*package\.json: /);
    });

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
        "when the directory of the tsconfig is read-only",
        async () => {
            const dir = fixture({ "app/tsconfig.json": tsconfig(), "app/a.ts": GOOD });
            link(dir, "app/node_modules/typescript", path.join(dir, "node_modules", "typescript"));
            chmodSync(path.join(dir, "app"), 0o555);
            try {
                const result = await tscfiles(dir, "app/a.ts");
                expect(result.code).toBe(2);
                expect(result.stderr).toContain("cannot create a temporary directory in");
            } finally {
                chmodSync(path.join(dir, "app"), 0o755);
            }
        },
    );

    it.each(["4.9.5", "8.0.0"])("when the project has TypeScript %s", async (unsupported) => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD }, null);
        fakeTypeScript(dir, "", unsupported);
        const result = await tscfiles(dir, "a.ts");
        expect(result.code).toBe(2);
        expect(result.stderr).toContain(
            `is TypeScript ${unsupported}; tscfiles supports TypeScript 5 to 7.`,
        );
    });
});

describe("tsc failures", () => {
    it("exits 2 and removes the temporary tsconfig when tsc crashes", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD }, null);
        fakeTypeScript(dir, "throw new Error('tsc blew up');");
        const result = await tscfiles(dir, "a.ts");
        expect(result.code).toBe(2);
        expect(result.stderr).toMatch(/^tscfiles: tsc exited with code 1:\n[\s\S]*tsc blew up/);
        expect(leftovers(dir)).toEqual([]);
    });

    it("exits 2 when tsc is killed by a signal", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD }, null);
        fakeTypeScript(dir, "process.kill(process.pid, 'SIGKILL');");
        const result = await tscfiles(dir, "a.ts");
        expect(result.code).toBe(2);
        expect(result.stderr).toBe("tscfiles: tsc was killed by SIGKILL\n");
        expect(leftovers(dir)).toEqual([]);
    });

    it("stops tsc after --timeout seconds", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD }, null);
        fakeTypeScript(dir, "setTimeout(() => {}, 60_000);");
        const result = await tscfiles(dir, "--timeout", "0.5", "a.ts");
        expect(result).toEqual({
            code: 2,
            stdout: "",
            stderr: "tscfiles: tsc did not finish within 0.5 seconds\n",
        });
        expect(leftovers(dir)).toEqual([]);
    });

    it("shows a problem with the temporary tsconfig without its location", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD }, null);
        fakeTypeScript(
            dir,
            `const config = process.argv[process.argv.indexOf("-p") + 1];
console.log(require("node:path").relative(process.cwd(), config) + "(1,30): error TS6053: File 'a.ts' not found.");
process.exitCode = 2;`,
        );
        expect(await tscfiles(dir, "a.ts")).toEqual({
            code: 1,
            stdout: "error TS6053: File 'a.ts' not found.\n\nFound 1 error.\n",
            stderr: "",
        });
    });

    it("accepts a timeout longer than setTimeout() can count", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD }, null);
        fakeTypeScript(dir, "setTimeout(() => {}, 300);");
        expect(await tscfiles(dir, "--timeout", "1e10", "a.ts")).toEqual({
            code: 0,
            stdout: "",
            stderr: "",
        });
    });

    // TypeScript 7's launcher does this on Windows and on Node.js before 22.15.
    it.skipIf(process.platform === "win32")(
        "stops a compiler that tsc runs as a child process when the time is up",
        async () => {
            const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD }, null);
            const pidFile = path.join(dir, "compiler.pid");
            const compiler = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 30_000);`;
            fakeTypeScript(
                dir,
                `require("node:child_process").execFileSync(process.execPath, ["-e", ${JSON.stringify(compiler)}], { stdio: "inherit" });`,
            );
            const started = Date.now();
            const result = await tscfiles(dir, "--timeout", "2", "a.ts");
            expect(result).toEqual({
                code: 2,
                stdout: "",
                stderr: "tscfiles: tsc did not finish within 2 seconds\n",
            });
            expect(Date.now() - started).toBeLessThan(10_000);
            const compilerPid = Number(readFileSync(pidFile, "utf8"));
            await until(() => !alive(compilerPid));
        },
    );

    it("passes on output that is not a diagnostic", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD }, null);
        fakeTypeScript(dir, "console.log('a notice'); console.error('a warning');");
        expect(await tscfiles(dir, "a.ts")).toEqual({
            code: 0,
            stdout: "",
            stderr: "a notice\na warning\n",
        });
    });
});

describe("the temporary tsconfig", () => {
    // Records what tsc was given, then runs the real tsc.
    const RECORD = `
const fs = require("node:fs");
const path = require("node:path");
const config = process.argv[process.argv.indexOf("-p") + 1];
fs.writeFileSync(path.join(process.cwd(), "record.json"), JSON.stringify({
    args: process.argv.slice(2),
    cwd: process.cwd(),
    config: JSON.parse(fs.readFileSync(config, "utf8")),
    configMode: fs.statSync(config).mode & 0o777,
    dirMode: fs.statSync(path.dirname(config)).mode & 0o777,
}));
require(TSC);`;

    it("extends the project's tsconfig, lists the files and lives in a private directory", async () => {
        const dir = fixture(
            {
                "tsconfig.json": tsconfig({ compilerOptions: { rootDirs: ["src", "generated"] } }),
                "src/a.ts": GOOD,
                "src/env.d.ts": "declare const ENV: string;\n",
                "src/legacy.d.mts": "export {};\n",
                "src/styles.d.css.ts": "export {};\n",
            },
            null,
        );
        fakeTypeScript(dir, RECORD);
        expect(await tscfiles(dir, "src/a.ts")).toEqual({ code: 0, stdout: "", stderr: "" });
        const record = JSON.parse(readFileSync(path.join(dir, "record.json"), "utf8"));
        const config = record.args[1];
        expect(record.args).toEqual(["-p", config, "--pretty", "false"]);
        expect(path.basename(config)).toBe("tsconfig.tscfiles.json");
        expect(path.basename(path.dirname(config))).toMatch(/^\.tscfiles-/);
        expect(path.dirname(path.dirname(config))).toBe(dir);
        expect(record.cwd).toBe(dir);
        expect(record.config.extends).toBe(path.join(dir, "tsconfig.json"));
        expect(record.config.include).toEqual([]);
        expect(new Set(record.config.files)).toEqual(
            new Set(
                ["src/a.ts", "src/env.d.ts", "src/legacy.d.mts", "src/styles.d.css.ts"].map((f) =>
                    path.join(dir, f),
                ),
            ),
        );
        expect(record.config.compilerOptions).toEqual({
            noEmit: true,
            emitDeclarationOnly: false,
            composite: false,
            incremental: false,
            tsBuildInfoFile: null,
            outDir: null,
            declarationDir: null,
            mapRoot: null,
            sourceRoot: null,
            types: [],
            rootDirs: [path.join(dir, "src"), path.join(dir, "generated")].map((p) =>
                p.split(path.sep).join("/"),
            ),
        });
        if (process.platform !== "win32") {
            expect(record.dirMode).toBe(0o700);
            expect(record.configMode).toBe(0o600);
        }
        expect(leftovers(dir)).toEqual([]);
    });
});

describe("--vue", () => {
    // A stand-in for vue-tsc that reports one error in each .vue file it is given.
    const VUE_TSC = `
const fs = require("node:fs");
const path = require("node:path");
const config = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf("-p") + 1], "utf8"));
for (const file of config.files.filter((f) => f.endsWith(".vue"))) {
    console.log(path.relative(process.cwd(), file) + "(3,7): error TS2322: Type 'string' is not assignable to type 'number'.");
}
process.exitCode = 2;`;

    it("runs the project's vue-tsc with the tsconfig that includes .vue files", async () => {
        const dir = fixture({
            "tsconfig.json": JSON.stringify({
                files: [],
                references: [{ path: "./tsconfig.app.json" }],
            }),
            "tsconfig.app.json": tsconfig({ include: ["src/**/*.ts", "src/**/*.vue"] }),
            "src/App.vue": "<script setup lang=\"ts\">\nconst n: number = 'x';\n</script>\n",
            "node_modules/vue-tsc/package.json": JSON.stringify({
                name: "vue-tsc",
                version: "3.4.1",
                bin: { "vue-tsc": "./bin/vue-tsc.cjs" },
            }),
            "node_modules/vue-tsc/bin/vue-tsc.cjs": VUE_TSC,
        });
        const result = await tscfiles(dir, "--vue", "--json", "src/App.vue");
        expect(result.code).toBe(1);
        const report = JSON.parse(result.stdout);
        expect(report.projects[0].tsconfig).toBe("tsconfig.app.json");
        expect(report.diagnostics).toEqual([
            expect.objectContaining({ file: path.join("src", "App.vue"), line: 3, code: 2322 }),
        ]);
        expect(result.stderr).toBe("");
    });

    it("exits 2 when the project has TypeScript 7, which vue-tsc does not support", async () => {
        const dir = fixture(
            { "tsconfig.json": tsconfig(), "src/App.vue": '<script setup lang="ts"></script>\n' },
            "7.0",
        );
        const result = await tscfiles(dir, "--vue", "src/App.vue");
        expect(result.code).toBe(2);
        expect(result.stderr).toContain("vue-tsc needs TypeScript 5 or 6");
    });

    it("exits 2 when vue-tsc is not installed", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD });
        const result = await tscfiles(dir, "--vue", "a.ts");
        expect(result.code).toBe(2);
        expect(result.stderr).toContain("vue-tsc is not installed in");
    });
});

describe("--help and --version", () => {
    it("prints the version from package.json", async () => {
        expect(await tscfiles(ROOT, "--version")).toEqual({
            code: 0,
            stdout: `${VERSION}\n`,
            stderr: "",
        });
    });

    it("prints usage", async () => {
        const result = await tscfiles(ROOT, "--help");
        expect(result.code).toBe(0);
        expect(result.stdout).toMatch(/^Usage: tscfiles \[options\] <file\.\.\.>/);
    });
});
