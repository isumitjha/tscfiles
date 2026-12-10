import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    alive,
    fakeTypeScript,
    fixture,
    leftovers,
    ROOT,
    tsconfig,
    until,
} from "./test/fixture.ts";

const CLI = path.join(ROOT, "src", "cli.ts");

function cli(cwd: string, ...args: string[]) {
    return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", timeout: 60_000 });
}

describe("the tscfiles command", () => {
    it("exits 0 without errors, 1 with type errors and 2 on usage errors", () => {
        const dir = fixture({
            "tsconfig.json": tsconfig(),
            "good.ts": "export const n: number = 1;\n",
            "bad.ts": "export const n: number = '1';\n",
        });
        expect(cli(dir, "good.ts")).toMatchObject({ status: 0, stdout: "", stderr: "" });
        expect(cli(dir, "bad.ts")).toMatchObject({
            status: 1,
            stdout: "bad.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n\nFound 1 error.\n",
        });
        expect(cli(dir, "--no-such-option", "good.ts")).toMatchObject({ status: 2, stdout: "" });
    });

    it.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
        "stops tsc and removes the temporary tsconfig on %s",
        async (name) => {
            const dir = fixture({ "tsconfig.json": tsconfig(), "a.ts": "export {};\n" }, null);
            const started = path.join(dir, "started");
            fakeTypeScript(
                dir,
                `require("node:fs").writeFileSync(${JSON.stringify(started)}, String(process.pid));\nsetTimeout(() => {}, 60_000);`,
            );
            const child = spawn(process.execPath, [CLI, "a.ts"], { cwd: dir, stdio: "ignore" });
            await until(() => existsSync(started));
            expect(leftovers(dir)).toHaveLength(1);
            child.kill(name);
            const [code, signal] = await once(child, "close");
            expect({ code, signal }).toEqual({ code: null, signal: name });
            expect(leftovers(dir)).toEqual([]);
            const tsc = Number(readFileSync(started, "utf8"));
            await until(() => !alive(tsc));
        },
    );
});
