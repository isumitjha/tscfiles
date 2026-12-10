import path from "node:path";
import { describe, expect, it } from "vitest";
import { fileKey, givenPath } from "./paths.ts";

// These run on every file system, including case-sensitive ones where the cases cannot be
// produced with real files.
describe("givenPath", () => {
    it("takes the case stored on disk for a name given in another case", () => {
        expect(givenPath("/p/src/one.ts", "/p/src/One.ts")).toBe("/p/src/One.ts");
        expect(givenPath("/P/SRC/B.TS", "/p/src/b.ts")).toBe("/p/src/b.ts");
    });

    it("keeps the path as given when a symlink leads elsewhere", () => {
        expect(givenPath("/p/app/src/shared/util.ts", "/p/shared/util.ts")).toBe(
            "/p/app/src/shared/util.ts",
        );
    });
});

describe("fileKey", () => {
    it("compares paths without regard to case on a case-insensitive file system", () => {
        const key = fileKey(false);
        expect(key("/p/src/One.ts")).toBe(key("/p/src/one.ts"));
        expect(key("/p/src/../src/a.ts")).toBe(key(path.resolve("/p/src/A.ts")));
    });

    it("tells cases apart on a case-sensitive file system", () => {
        const key = fileKey(true);
        expect(key("/p/src/One.ts")).not.toBe(key("/p/src/one.ts"));
        expect(key("/p/src/../src/a.ts")).toBe(key("/p/src/a.ts"));
    });
});
