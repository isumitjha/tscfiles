import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { SetupError } from "./project.ts";

/** Runs git without a shell. */
function git(cwd: string, args: string[]) {
    const result = spawnSync("git", args, {
        cwd,
        encoding: "utf8",
        timeout: 60_000,
        maxBuffer: 256 * 1024 * 1024,
    });
    if (result.error) {
        throw new SetupError(`--changed needs git: ${result.error.message}`);
    }
    return result;
}

function output(cwd: string, args: string[]): string {
    const result = git(cwd, args);
    if (result.status !== 0) {
        throw new SetupError(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
    }
    return result.stdout;
}

/**
 * Files ending in one of `extensions` that differ from HEAD, staged or not, and new files that
 * git does not ignore, anywhere in the repository around `cwd`. Deleted files are left out.
 */
export function changedFiles(cwd: string, extensions: string[]): string[] {
    const top = git(cwd, ["rev-parse", "--show-toplevel"]);
    if (top.status !== 0) {
        throw new SetupError(`--changed needs a git repository: ${top.stderr.trim()}`);
    }
    const root = top.stdout.trim();
    // Before the first commit there is no HEAD, and every file in the index is new.
    const head = git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).status === 0;
    const changed = head
        ? output(root, ["diff", "--name-only", "-z", "--diff-filter=d", "HEAD", "--"])
        : output(root, ["ls-files", "--cached", "-z"]);
    const untracked = output(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
    return [...new Set(`${changed}${untracked}`.split("\0"))]
        .filter((name) => extensions.some((extension) => name.endsWith(extension)))
        .map((name) => path.join(root, name))
        .filter((file) => statSync(file, { throwIfNoEntry: false })?.isFile());
}
