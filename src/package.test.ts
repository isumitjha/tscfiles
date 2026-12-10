import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { fixture, link, ROOT, TYPESCRIPT, tsconfig, VERSION } from "./test/fixture.ts";

// `npm pack` builds the package through its prepare script, as an install from GitHub does.
describe.skipIf(process.platform === "win32")("the packed package", () => {
    const out = realpathSync(mkdtempSync(path.join(os.tmpdir(), "tscfiles-pack-")));
    afterAll(() => rmSync(out, { recursive: true, force: true }));
    const npm = (cwd: string, ...args: string[]) =>
        spawnSync("npm", args, { cwd, encoding: "utf8", timeout: 120_000 });

    it("contains the compiled code and no tests, and runs once installed", () => {
        const pack = npm(ROOT, "pack", "--json", "--pack-destination", out);
        expect(pack.status, pack.stderr).toBe(0);
        const [{ filename, files }] = JSON.parse(pack.stdout);
        const paths: string[] = files.map((f: { path: string }) => f.path);
        expect(paths).toContain("dist/cli.js");
        expect(paths.filter((p) => !/^dist\/[a-z]+\.js$/.test(p)).sort()).toEqual([
            "LICENSE",
            "README.md",
            "package.json",
        ]);

        const project = fixture(
            {
                "package.json": JSON.stringify({ name: "fixture", private: true }),
                "tsconfig.json": tsconfig(),
                "src/bad.ts": "export const n: number = '1';\n",
            },
            null,
        );
        const install = npm(
            project,
            "install",
            "--offline",
            "--no-audit",
            "--no-fund",
            "--no-save",
            path.join(out, filename),
        );
        expect(install.status, install.stderr).toBe(0);
        link(project, "node_modules/typescript", TYPESCRIPT["6.0"]);
        const bin = path.join(project, "node_modules", ".bin", "tscfiles");
        expect(spawnSync(bin, ["--version"], { encoding: "utf8" }).stdout).toBe(`${VERSION}\n`);
        const run = spawnSync(bin, ["src/bad.ts"], { cwd: project, encoding: "utf8" });
        expect(run.status).toBe(1);
        expect(run.stdout).toContain("src/bad.ts(1,14): error TS2322:");
    });
});
