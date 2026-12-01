"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { EVENT_PREFIX, parseEventLine, findTestLine, lineSplitter } = require("../lib/protocol");

const RUNNER_CLI = path.resolve(__dirname, "../../../tests/js/lib/cli.js");

test("the event prefix is the one the runner prints", async () => {
    const cli = await import(pathToFileURL(RUNNER_CLI).href);
    assert.equal(EVENT_PREFIX, cli.EVENT_PREFIX, "extension and runner disagree on the event prefix");
    const line = cli.eventLine({ type: "pass", id: "a.test.js › x", ms: 3 });
    assert.deepEqual(parseEventLine(line), { type: "pass", id: "a.test.js › x", ms: 3 });
});

test("a line without the prefix is plain output, not an event", () => {
    for (const line of ["", "PASS  a.test.js › x", ` ${EVENT_PREFIX}{"type":"pass"}`, "@@cjs-test{\"type\":\"pass\"}"]) {
        assert.equal(parseEventLine(line), null, `${JSON.stringify(line)} was parsed as an event`);
    }
});

test("a prefixed line that is not valid JSON is reported, never ignored", () => {
    assert.throws(() => parseEventLine(`${EVENT_PREFIX}{"type":`), (e) => e instanceof Error && e.message.startsWith('malformed runner event: {"type": ('));
});

test("a prefixed JSON line without a string type is reported", () => {
    for (const json of ["{}", "null", '{"type":3}', "[]"]) {
        assert.throws(() => parseEventLine(EVENT_PREFIX + json), { message: `runner event without a type: ${json}` }, json);
    }
});

test("findTestLine finds test() and test.skip() with every quote style", () => {
    const source = [
        "import { test } from './lib/harness.js';",
        'test("double quoted", (t) => {});',
        "test('single quoted', (t) => {});",
        "test.skip(`backtick (with parens)`, 'CR #5', (t) => {});",
    ].join("\n");
    assert.equal(findTestLine(source, "double quoted"), 1);
    assert.equal(findTestLine(source, "single quoted"), 2);
    assert.equal(findTestLine(source, "backtick (with parens)"), 3);
});

test("findTestLine finds a name moved to the line after test(", () => {
    const source = ['test.skip(', '    "a long name",', '    "reason",', '    (t) => {});'].join("\n");
    assert.equal(findTestLine(source, "a long name"), 0, "the range must point at the test( call");
});

test("findTestLine ignores the name outside a test() call and returns null when absent", () => {
    const source = ['// "mentioned" in a comment', 'const label = "mentioned";', 'test("other", () => {});'].join("\n");
    assert.equal(findTestLine(source, "mentioned"), null);
    assert.equal(findTestLine(source, "missing"), null);
    assert.equal(findTestLine(source, "othe"), null, "a prefix of a name must not match");
});

test("lineSplitter reassembles lines split across chunks and flushes the last one", () => {
    const lines = [];
    const splitter = lineSplitter((l) => lines.push(l));
    for (const chunk of ["fir", "st\nsec", "ond\n\nthi", "rd"]) splitter.push(chunk);
    assert.deepEqual(lines, ["first", "second", ""], "complete lines only before end()");
    splitter.end();
    assert.deepEqual(lines, ["first", "second", "", "third"]);
    splitter.end();
    assert.deepEqual(lines, ["first", "second", "", "third"], "end() must not repeat the last line");
});
