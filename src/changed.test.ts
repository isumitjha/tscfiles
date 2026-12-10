import { spawnSync } from "node:child_process";
import { renameSync, unlinkSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fixture, tscfiles, tsconfig, write } from "./test/fixture.ts";

const GOOD = "export const good: number = 1;\n";
const BAD = "export const bad: number = 'not a number';\n";

function git(cwd: string, ...args: string[]): void {
    const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
    const result = spawnSync("git", [...identity, "-c", "commit.gpgsign=false", ...args], {
        cwd,
        encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
}

/** A repository with one commit, then changes of every kind. */
function repository(): string {
    const dir = fixture({
        ".gitignore": "node_modules\ngenerated/\n",
        "tsconfig.json": tsconfig(),
        "src/edited.ts": GOOD,
        "src/staged.ts": GOOD,
        "src/untouched.ts": BAD,
        "src/deleted.ts": GOOD,
        "src/old-name.ts": GOOD,
        "docs/notes.md": "",
    });
    git(dir, "init", "--quiet");
    git(dir, "add", ".");
    git(dir, "commit", "--quiet", "-m", "first");
    write(dir, {
        "src/edited.ts": BAD,
        "src/staged.ts": `${GOOD}export const more = 2;\n`,
        "src/new file.tsx": "export const n: number = 1;\n",
        "src/plain.js": "export const x = 1;\n",
        "generated/ignored.ts": BAD,
        "docs/notes.md": "changed",
    });
    git(dir, "add", "src/staged.ts");
    unlinkSync(path.join(dir, "src/deleted.ts"));
    renameSync(path.join(dir, "src/old-name.ts"), path.join(dir, "src/new-name.ts"));
    return dir;
}

function checked(stdout: string): string[] {
    return JSON.parse(stdout)
        .projects.flatMap((p: { files: string[] }) => p.files)
        .sort();
}

describe("--changed", () => {
    it("checks changed, staged and new TypeScript files that git does not ignore", async () => {
        const dir = repository();
        const result = await tscfiles(dir, "--changed", "--json");
        expect(checked(result.stdout)).toEqual(
            ["src/edited.ts", "src/new file.tsx", "src/new-name.ts", "src/staged.ts"].map((f) =>
                path.join(...f.split("/")),
            ),
        );
        expect(result.code).toBe(1);
        expect(JSON.parse(result.stdout).diagnostics).toEqual([
            expect.objectContaining({ file: path.join("src", "edited.ts"), code: 2322 }),
        ]);
    });

    it("covers the whole repository from a subdirectory, and adds files given by name", async () => {
        const dir = repository();
        const result = await tscfiles(
            path.join(dir, "docs"),
            "--changed",
            "--json",
            "../src/untouched.ts",
        );
        expect(checked(result.stdout)).toEqual(
            [
                "src/edited.ts",
                "src/new file.tsx",
                "src/new-name.ts",
                "src/staged.ts",
                "src/untouched.ts",
            ].map((f) => path.join("..", ...f.split("/"))),
        );
    });

    it("treats every file as new before the first commit", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD, "b.ts": GOOD });
        git(dir, "init", "--quiet");
        git(dir, "add", "a.ts");
        const result = await tscfiles(dir, "--changed", "--json");
        expect(checked(result.stdout)).toEqual(["a.ts", "b.ts"]);
    });

    it("exits 0 and says so when no TypeScript file has changed", async () => {
        const dir = fixture({
            "tsconfig.json": tsconfig(),
            "a.ts": BAD,
            ".gitignore": "node_modules\n",
        });
        git(dir, "init", "--quiet");
        git(dir, "add", ".");
        git(dir, "commit", "--quiet", "-m", "first");
        expect(await tscfiles(dir, "--changed")).toEqual({
            code: 0,
            stdout: "",
            stderr: "tscfiles: no TypeScript files have changed\n",
        });
    });

    it("skips a changed file with no tsconfig above it, but not one named", async () => {
        const dir = fixture({
            ".gitignore": "node_modules\n",
            "app/tsconfig.json": tsconfig(),
            "app/src/edited.ts": GOOD,
        });
        git(dir, "init", "--quiet");
        git(dir, "add", ".");
        git(dir, "commit", "--quiet", "-m", "first");
        write(dir, { "app/src/edited.ts": BAD, "scripts/release.ts": GOOD });
        const result = await tscfiles(dir, "--changed");
        expect(result.code).toBe(1);
        expect(result.stdout).toContain(
            `${path.join("app", "src", "edited.ts")}(1,14): error TS2322`,
        );
        expect(result.stderr).toBe(
            `tscfiles: warning: no tsconfig.json above ${path.join("scripts", "release.ts")}; skipping it\n`,
        );
        const named = await tscfiles(dir, "--changed", "scripts/release.ts");
        expect(named.code).toBe(2);
        expect(named.stderr).toContain("no tsconfig.json in");
    });

    it("exits 2 outside a git repository", async () => {
        const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": GOOD });
        const ceiling = process.env.GIT_CEILING_DIRECTORIES;
        process.env.GIT_CEILING_DIRECTORIES = path.dirname(dir);
        try {
            const result = await tscfiles(dir, "--changed");
            expect(result.code).toBe(2);
            expect(result.stderr).toMatch(/^tscfiles: --changed needs a git repository: /);
        } finally {
            if (ceiling === undefined) {
                delete process.env.GIT_CEILING_DIRECTORIES;
            } else {
                process.env.GIT_CEILING_DIRECTORIES = ceiling;
            }
        }
    });
});
