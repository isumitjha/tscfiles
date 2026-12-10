import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatDiagnostic, parseDiagnostics } from "./diagnostics.ts";

const cwd = path.resolve("/project");

describe("parseDiagnostics", () => {
    it("reads located diagnostics relative to the directory tsc ran in", () => {
        const output =
            "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n" +
            "../shared/b.ts(10,1): error TS2304: Cannot find name 'x'.\n";
        expect(parseDiagnostics(output, cwd)).toEqual({
            diagnostics: [
                {
                    file: path.resolve(cwd, "src/a.ts"),
                    line: 3,
                    column: 7,
                    category: "error",
                    code: 2322,
                    message: "Type 'string' is not assignable to type 'number'.",
                },
                {
                    file: path.resolve(cwd, "../shared/b.ts"),
                    line: 10,
                    column: 1,
                    category: "error",
                    code: 2304,
                    message: "Cannot find name 'x'.",
                },
            ],
            other: [],
        });
    });

    it("keeps indented lines with the diagnostic they belong to", () => {
        const output =
            "src/a.ts(1,7): error TS2322: Type '{ a: string; }' is not assignable to type 'T'.\r\n" +
            "  Types of property 'a' are incompatible.\r\n" +
            "    Type 'string' is not assignable to type 'number'.\r\n" +
            "src/b.ts(2,1): error TS1005: ';' expected.\r\n";
        const { diagnostics } = parseDiagnostics(output, cwd);
        expect(diagnostics.map((d) => d.message)).toEqual([
            "Type '{ a: string; }' is not assignable to type 'T'.\n" +
                "  Types of property 'a' are incompatible.\n" +
                "    Type 'string' is not assignable to type 'number'.",
            "';' expected.",
        ]);
    });

    it("reads diagnostics that are not about one file", () => {
        const output =
            "error TS2688: Cannot find type definition file for 'node'.\n" +
            "  The file is in the program because:\n" +
            "    Entry point of type library 'node' specified in compilerOptions\n";
        expect(parseDiagnostics(output, cwd).diagnostics).toEqual([
            {
                category: "error",
                code: 2688,
                message:
                    "Cannot find type definition file for 'node'.\n" +
                    "  The file is in the program because:\n" +
                    "    Entry point of type library 'node' specified in compilerOptions",
            },
        ]);
    });

    it("finds the file name when it contains spaces, parentheses or a leading dash", () => {
        const output =
            "src/my file (1,2).ts(4,5): error TS2322: x\n" + "-dash.ts(1,1): error TS2322: y\n";
        const files = parseDiagnostics(output, cwd).diagnostics.map((d) => d.file);
        expect(files).toEqual([
            path.resolve(cwd, "src/my file (1,2).ts"),
            path.resolve(cwd, "-dash.ts"),
        ]);
    });

    it("reads a file name that starts with a space as a new diagnostic", () => {
        const output = "../lib/x.ts(1,1): error TS2322: x\n b.ts(2,3): error TS2322: y\n";
        const { diagnostics } = parseDiagnostics(output, cwd);
        expect(diagnostics.map((d) => [d.file, d.message])).toEqual([
            [path.resolve(cwd, "../lib/x.ts"), "x"],
            [path.resolve(cwd, " b.ts"), "y"],
        ]);
    });

    it("is not misled by a message that quotes a location", () => {
        const output =
            "src/a.ts(1,7): error TS2322: Type '\"b.ts(3,4): error TS1: no\"' is not assignable to type 'number'.\n";
        const [diagnostic] = parseDiagnostics(output, cwd).diagnostics;
        expect(diagnostic?.file).toBe(path.resolve(cwd, "src/a.ts"));
        expect(diagnostic?.line).toBe(1);
        expect(diagnostic?.code).toBe(2322);
    });

    it("returns lines that are not diagnostics separately", () => {
        const output =
            "Debug Failure. False expression.\n" +
            "    at Object.check (typescript.js:1:1)\n" +
            "src/a.ts(1,1): error TS1005: ';' expected.\n";
        const { diagnostics, other } = parseDiagnostics(output, cwd);
        expect(other).toEqual([
            "Debug Failure. False expression.",
            "    at Object.check (typescript.js:1:1)",
        ]);
        expect(diagnostics).toHaveLength(1);
    });

    it("reads warnings and messages as well as errors", () => {
        const output = "a.ts(1,1): warning TS1: w\nmessage TS2: m\n";
        expect(parseDiagnostics(output, cwd).diagnostics.map((d) => d.category)).toEqual([
            "warning",
            "message",
        ]);
    });
});

describe("formatDiagnostic", () => {
    it("prints tsc's format with the file relative to the given directory", () => {
        const diagnostic = {
            file: path.resolve(cwd, "packages/a/src/x.ts"),
            line: 2,
            column: 9,
            category: "error" as const,
            code: 2322,
            message: "Nope.",
        };
        expect(formatDiagnostic(diagnostic, path.resolve(cwd, "packages"))).toBe(
            `${path.join("a", "src", "x.ts")}(2,9): error TS2322: Nope.`,
        );
    });

    it("prints a diagnostic without a file as tsc does", () => {
        expect(formatDiagnostic({ category: "error", code: 5023, message: "Unknown." }, cwd)).toBe(
            "error TS5023: Unknown.",
        );
    });
});
