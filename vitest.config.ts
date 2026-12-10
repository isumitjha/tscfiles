import { defineConfig } from "vitest/config";

export default defineConfig({
    // Most tests start a real tsc, which takes a second or two on a busy machine.
    test: { testTimeout: 60_000 },
});
