import path from "node:path";

/**
 * A file named on the command line, as the check uses it: the path as given, so that a file
 * reached through a symlink belongs to the tsconfig around the link, but in the case stored on
 * disk (`real`), since given `one.ts` for `One.ts` TypeScript would see two names for one file.
 */
export function givenPath(absolute: string, real: string): string {
    return real.toLowerCase() === absolute.toLowerCase() ? real : absolute;
}

/** A function that turns a path into the form used to compare paths on this file system. */
export function fileKey(caseSensitive: boolean): (file: string) => string {
    return (file) => {
        const normal = path.resolve(file);
        return caseSensitive ? normal : normal.toLowerCase();
    };
}
