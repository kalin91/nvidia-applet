"use strict";
// The extension's side of the tests/js/run.js --json protocol (see tests/js/lib/cli.js).
// Pure functions only: no vscode, no child processes, so Node's test runner covers them.

/**
 * Prefix of every machine-readable line printed by the runner. It must match EVENT_PREFIX in
 * tests/js/lib/cli.js; test/protocol.test.js imports that module and fails if they drift.
 */
const EVENT_PREFIX = "@@cjs-test ";

/** Text that ends right before a test name: `test(` or `test.skip(`. */
const TEST_CALL_END = /\btest(?:\.skip)?\(\s*$/;

/**
 * Parses one runner output line.
 *
 * @param {string} line - A stdout line, without its trailing newline.
 * @returns {object|null} The event, or null for a plain output line (the tests' own prints).
 * @throws {Error} When a prefixed line is not valid JSON or has no "type": that is a protocol
 *   bug, and swallowing it would turn a broken run into a silently empty one.
 */
function parseEventLine(line) {
    if (!line.startsWith(EVENT_PREFIX)) return null;
    const json = line.slice(EVENT_PREFIX.length);
    let event;
    try {
        event = JSON.parse(json);
    } catch (e) {
        throw new Error(`malformed runner event: ${json} (${e.message})`);
    }
    if (!event || typeof event.type !== "string") throw new Error(`runner event without a type: ${json}`);
    return event;
}

/**
 * Finds the line where a test is registered, so the editor can show its ▶ button and jump to it.
 *
 * Looks for `test("<name>"` / `test.skip("<name>"` with any quote style. Names are matched
 * literally (they may contain regex characters such as parentheses).
 *
 * @param {string} source - The test file's text.
 * @param {string} name - The test name.
 * @returns {number|null} The zero-based line, or null when the call cannot be found
 *   (e.g. a name built at runtime).
 */
function findTestLine(source, name) {
    const lines = source.split("\n");
    for (let i = 0; i < lines.length; i++) {
        for (const quote of ['"', "'", "`"]) {
            const literal = quote + name + quote;
            const at = lines[i].indexOf(literal);
            if (at === -1) continue;
            const before = lines[i].slice(0, at);
            if (TEST_CALL_END.test(before)) return i;
            // Formatters may move a long name to the line after `test(`
            if (before.trim() === "" && i > 0 && TEST_CALL_END.test(lines[i - 1])) return i - 1;
        }
    }
    return null;
}

/**
 * Splits a stream of chunks into lines, calling `onLine` for each complete one.
 *
 * @param {(line: string) => void} onLine - Called with every line, without "\n".
 * @returns {{push: (chunk: string) => void, end: () => void}} Feed chunks with push(); end()
 *   flushes a last line that has no trailing newline.
 */
function lineSplitter(onLine) {
    let pending = "";
    return {
        push(chunk) {
            pending += chunk;
            const parts = pending.split("\n");
            pending = parts.pop();
            for (const part of parts) onLine(part);
        },
        end() {
            if (pending) onLine(pending);
            pending = "";
        },
    };
}

module.exports = { EVENT_PREFIX, parseEventLine, findTestLine, lineSplitter };
