// Controls the fake nvidia-smi (fixtures/fake-nvidia-smi.py) for the current test.
// The runner clears every FAKE_SMI_* variable and points FAKE_SMI_LOG at the test's own temp
// directory before each test, so settings and call logs never leak between tests.
import GLib from "gi://GLib";
import { readText } from "./loader.js";

export const FAKE_SMI_VARS = ["FAKE_SMI_LOG", "FAKE_SMI_DELAY", "FAKE_SMI_FAIL", "FAKE_SMI_FAIL_STREAM", "FAKE_SMI_PREFIX", "FAKE_SMI_NO_DATA"];

/**
 * Configures the fake for the next spawns. Options left out are cleared.
 * @param {{delay?: number, fail?: boolean, failStream?: "stdout"|"stderr", prefix?: string, noData?: boolean}} opts
 */
export function fakeSmi({ delay, fail, failStream, prefix, noData } = {}) {
    const set = (name, value) => (value === undefined || value === false ? GLib.unsetenv(name) : GLib.setenv(name, String(value), true));
    set("FAKE_SMI_DELAY", delay);
    set("FAKE_SMI_FAIL", fail ? "1" : undefined);
    set("FAKE_SMI_FAIL_STREAM", failStream);
    set("FAKE_SMI_PREFIX", prefix);
    set("FAKE_SMI_NO_DATA", noData ? "1" : undefined);
}

/** Every call the fake received in this test, as argv arrays (without the program name). */
export function smiCalls(t) {
    const path = `${t.tmpDir}/calls.log`;
    if (!GLib.file_test(path, GLib.FileTest.EXISTS)) return [];
    return readText(path).split("\n").filter(Boolean).map((line) => JSON.parse(line));
}
