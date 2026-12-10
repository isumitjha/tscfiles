import path from "node:path";

export type Category = "error" | "warning" | "message";

export interface Diagnostic {
    /** Absolute path, or undefined for a diagnostic that is not about one file. */
    file?: string;
    line?: number;
    column?: number;
    category: Category;
    code: number;
    message: string;
}

// `src/a.ts(3,7): error TS2322: ...` as `tsc --pretty false` prints it. The file name is matched
// lazily, so a message that quotes something like `(1,2): error TS1: ` cannot move the split.
const LOCATED = /^(.+?)\((\d+),(\d+)\): (error|warning|message) TS(\d+): (.*)$/;
const GLOBAL = /^(error|warning|message) TS(\d+): (.*)$/;

/**
 * Splits tsc output into diagnostics, resolving file names against the directory tsc ran in.
 * Lines that are not part of a diagnostic are returned in `other`.
 */
export function parseDiagnostics(
    output: string,
    cwd: string,
): { diagnostics: Diagnostic[]; other: string[] } {
    const diagnostics: Diagnostic[] = [];
    const other: string[] = [];
    let last: Diagnostic | undefined;
    for (const line of output.split(/\r?\n/)) {
        if (line === "") {
            continue;
        }
        const located = LOCATED.exec(line);
        // Chained messages and "The file is in the program because:" details are indented. A
        // located diagnostic comes first, for a file whose name starts with a space.
        if (!located && last && /^\s/.test(line)) {
            last.message += `\n${line}`;
            continue;
        }
        const global = located ? null : GLOBAL.exec(line);
        if (located) {
            const [, file = "", row, column, category, code, message = ""] = located;
            last = {
                file: path.resolve(cwd, file),
                line: Number(row),
                column: Number(column),
                category: category as Category,
                code: Number(code),
                message,
            };
        } else if (global) {
            const [, category, code, message = ""] = global;
            last = { category: category as Category, code: Number(code), message };
        } else {
            other.push(line);
            last = undefined;
            continue;
        }
        diagnostics.push(last);
    }
    return { diagnostics, other };
}

/** One diagnostic in tsc's format, with its file name relative to `cwd`. */
export function formatDiagnostic(diagnostic: Diagnostic, cwd: string): string {
    const { file, line, column, category, code, message } = diagnostic;
    const where = file === undefined ? "" : `${path.relative(cwd, file)}(${line},${column}): `;
    return `${where}${category} TS${code}: ${message}`;
}
