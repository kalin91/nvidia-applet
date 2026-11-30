// Test registry and per-test context used by run.js and every *.test.js file.

const registry = [];
let currentFile = "";

/** Called by the runner before importing each test file, so tests know where they come from. */
export function setCurrentFile(file) {
    currentFile = file;
}

export function registeredTests() {
    return registry;
}

/**
 * Registers a test. `fn(t)` may be async; `t` is the per-test context built by the runner
 * (see TestContext).
 */
export function test(name, fn) {
    registry.push({ name, fn, file: currentFile, skip: null });
}

/**
 * Registers a test that is known to fail because of an open issue. It is listed as SKIP with
 * `reason`, so the expected behavior stays written down and becomes the regression test once
 * the issue is fixed (remove `.skip` then).
 */
test.skip = (name, reason, fn) => {
    registry.push({ name, fn, file: currentFile, skip: reason });
};

/** Order-insensitive (for object keys) structural equality, so assertions compare values only. */
export function deepEqual(a, b) {
    return canonical(a) === canonical(b);
}

function canonical(value) {
    return JSON.stringify(value, (_key, v) => {
        if (v && typeof v === "object" && !Array.isArray(v)) {
            return Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]));
        }
        // Keep undefined and NaN visible instead of letting JSON turn them into null
        if (v === undefined) return "<undefined>";
        if (typeof v === "number" && Number.isNaN(v)) return "<NaN>";
        return v;
    });
}

export const show = (v) => canonical(v);

/**
 * Soft assertions: every failed check is recorded with its message, so one run reports all the
 * broken expectations of a test instead of stopping at the first.
 */
export class TestContext {
    constructor(tmpDir) {
        this.tmpDir = tmpDir;
        this.failures = [];
    }

    check(condition, message) {
        if (!condition) this.failures.push(message);
    }

    eq(actual, expected, message) {
        if (!deepEqual(actual, expected)) {
            this.failures.push(`${message}\n        expected: ${show(expected)}\n        actual:   ${show(actual)}`);
        }
    }

    notEq(actual, unexpected, message) {
        if (deepEqual(actual, unexpected)) this.failures.push(`${message}\n        got the excluded value: ${show(actual)}`);
    }
}
