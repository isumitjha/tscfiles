#!/usr/bin/env node
import { main } from "./main.ts";

const controller = new AbortController();
let received: NodeJS.Signals | undefined;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
        received ??= signal;
        controller.abort();
    });
}

try {
    process.exitCode = await main(process.argv.slice(2), {
        cwd: process.cwd(),
        stdout: (text) => process.stdout.write(text),
        stderr: (text) => process.stderr.write(text),
        signal: controller.signal,
    });
} catch (error) {
    if (!received) {
        process.stderr.write(`tscfiles: unexpected error: ${(error as Error).stack ?? error}\n`);
        process.exitCode = 2;
    }
}
// The temporary files are gone by now; end the way the signal would have ended the process.
if (received) {
    process.removeAllListeners(received);
    process.kill(process.pid, received);
}
