// The runner's own command line (lib/cli.js): the protocol the VS Code extension depends on.
import { test } from "./lib/harness.js";
import { assertUniqueIds, EVENT_PREFIX, eventLine, parseArgs, selectTests, testId } from "./lib/cli.js";

// Distinct files and names, and a name that is a substring of another, so a crossed or
// fuzzy selection is visible
const TESTS = [
    { file: "a.test.js", name: "parses one GPU" },
    { file: "a.test.js", name: "parses one GPU with a warning" },
    { file: "b.test.js", name: "times out" },
];

test("parseArgs keeps the plain filter and reads every option", (t) => {
    t.eq(parseArgs([]), { filter: "", json: false, list: false, ids: [] }, "no arguments");
    t.eq(parseArgs(["warning"]), { filter: "warning", json: false, list: false, ids: [] }, "a bare word is the filter, as before");
    t.eq(parseArgs(["--list", "--json"]), { filter: "", json: true, list: true, ids: [] }, "--list --json");
    t.eq(parseArgs(["--json", "--id", "a.test.js › x", "--id", "b.test.js › y"]),
        { filter: "", json: true, list: false, ids: ["a.test.js › x", "b.test.js › y"] }, "repeated --id keeps every id in order");
});

test("parseArgs rejects an unknown option and an --id without a value", (t) => {
    for (const [argv, message] of [[["--jsn"], "unknown option --jsn"], [["--json", "--id"], "--id needs a test id"]]) {
        let error = null;
        try {
            parseArgs(argv);
        } catch (e) {
            error = e;
        }
        t.check(error instanceof Error, `${JSON.stringify(argv)} did not throw`);
        t.eq(error?.message, message, `${JSON.stringify(argv)} threw the wrong message`);
    }
});

test("selectTests with ids returns exactly those tests, in the requested order", (t) => {
    const ids = [testId(TESTS[2]), testId(TESTS[0])];
    t.eq(selectTests(TESTS, { filter: "", ids }), [TESTS[2], TESTS[0]], "exact selection");
    t.eq(selectTests(TESTS, { filter: "", ids: [testId(TESTS[0])] }), [TESTS[0]],
        "an id that is a prefix of another test's id must not select both");
});

test("selectTests rejects unknown ids instead of running nothing", (t) => {
    let error = null;
    try {
        selectTests(TESTS, { filter: "", ids: [testId(TESTS[1]), "a.test.js › renamed", "c.test.js › gone"] });
    } catch (e) {
        error = e;
    }
    t.eq(error?.message, "unknown test id(s): a.test.js › renamed, c.test.js › gone", "every unknown id is named");
});

test("selectTests without ids keeps the substring filter over file and name", (t) => {
    t.eq(selectTests(TESTS, { filter: "", ids: [] }), TESTS, "an empty filter selects everything");
    t.eq(selectTests(TESTS, { filter: "warning", ids: [] }), [TESTS[1]], "name substring");
    t.eq(selectTests(TESTS, { filter: "b.test.js", ids: [] }), [TESTS[2]], "file name");
});

test("assertUniqueIds rejects two tests with the same id and names it", (t) => {
    let error = null;
    try {
        assertUniqueIds([...TESTS, { file: "b.test.js", name: "times out" }]);
    } catch (e) {
        error = e;
    }
    t.eq(error?.message, "duplicate test id: b.test.js › times out", "duplicate id");
    let unexpected = null;
    try {
        assertUniqueIds([...TESTS, { file: "c.test.js", name: "times out" }]);
    } catch (e) {
        unexpected = e;
    }
    t.eq(unexpected, null, "the same name in another file is a different id");
});

test("eventLine prefixes one JSON object per line", (t) => {
    const line = eventLine({ type: "fail", id: "a.test.js › x", failures: ["multi\nline"] });
    t.check(line.startsWith(EVENT_PREFIX), `missing prefix: ${line}`);
    t.check(!line.includes("\n"), "a newline inside an event would split it in two for the reader");
    t.eq(JSON.parse(line.slice(EVENT_PREFIX.length)), { type: "fail", id: "a.test.js › x", failures: ["multi\nline"] }, "round trip");
});
