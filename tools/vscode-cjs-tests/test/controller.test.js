"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createCjsTestController } = require("../lib/controller");
const { EVENT_PREFIX } = require("../lib/protocol");
const { fakeVscode, scriptedSpawn, cancellationToken } = require("./fakes");

const ev = (event) => EVENT_PREFIX + JSON.stringify(event);
const RUNNER = "tests/js/run.js";

// Two files, three tests; every id/name/line differs so a crossed mapping is visible
const LISTED = [
    { id: "a.test.js › first", file: "a.test.js", name: "first", skip: null },
    { id: "a.test.js › second", file: "a.test.js", name: "second", skip: null },
    { id: "b.test.js › pinned bug", file: "b.test.js", name: "pinned bug", skip: "CR #5" },
];
const SOURCES = {
    "a.test.js": 'import { test } from "./lib/harness.js";\n\ntest("first", (t) => {});\ntest("second", (t) => {});\n',
    "b.test.js": '// header\n// header\n// header\n// header\ntest.skip("pinned bug", "CR #5", (t) => {});\n',
};

/** A workspace with a folder that has the runner and test files, plus one that does not. */
function workspace(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "cjs-tests-ext-"));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const other = path.join(base, "ui");
    const root = path.join(base, "main");
    fs.mkdirSync(other);
    fs.mkdirSync(path.join(root, "tests/js"), { recursive: true });
    fs.writeFileSync(path.join(root, RUNNER), "// runner\n");
    for (const [file, text] of Object.entries(SOURCES)) fs.writeFileSync(path.join(root, "tests/js", file), text);
    // The folder without the runner comes first: the controller must pick the right one
    return { root, folders: [other, root] };
}

/**
 * Builds a controller on fakes. `script` decides what each spawned runner does (see
 * scriptedSpawn); by default listing returns LISTED.
 */
function setup(t, { script, config } = {}) {
    const ws = workspace(t);
    const listing = { stdout: [ev({ type: "list", tests: LISTED })], code: 0 };
    const spawn = scriptedSpawn(script || (() => listing));
    const fake = fakeVscode({ folders: ws.folders, config });
    const ctl = createCjsTestController(fake.vscode, {
        spawn,
        readFile: (f) => fs.readFileSync(f, "utf8"),
        exists: (f) => fs.existsSync(f),
    });
    t.after(() => ctl.disposables.forEach((d) => d.dispose()));
    return { ...fake, ...ctl, spawn, root: ws.root, folders: ws.folders };
}

const itemIds = (collection) => {
    const ids = [];
    collection.forEach((i) => ids.push(i.id));
    return ids;
};
const runProfile = (env) => env.controller.profiles[0].handler;
/** Discovery output first, then whatever the run should print. */
const listThen = (runPlan) => (call) => (call.args.includes("--list") ? { stdout: [ev({ type: "list", tests: LISTED })], code: 0 } : runPlan(call));

test("discovery lists every test under its file, with the line of its test() call", async (t) => {
    const env = setup(t);
    await env.discover();

    assert.deepEqual(env.spawn.calls.map((c) => [c.command, c.args, c.options.cwd]), [["cjs", ["-m", RUNNER, "--list", "--json"], env.root]]);
    assert.deepEqual(itemIds(env.controller.items), ["file:a.test.js", "file:b.test.js"]);
    const a = env.controller.items.get("file:a.test.js");
    const b = env.controller.items.get("file:b.test.js");
    assert.deepEqual(itemIds(a.children), ["a.test.js › first", "a.test.js › second"]);
    assert.deepEqual(itemIds(b.children), ["b.test.js › pinned bug"]);
    for (const [item, line] of [[a.children.get("a.test.js › first"), 2], [a.children.get("a.test.js › second"), 3], [b.children.get("b.test.js › pinned bug"), 4]]) {
        assert.equal(item.range && item.range.startLine, line, `${item.id} points at the wrong line`);
        assert.equal(item.uri.fsPath, path.join(env.root, "tests/js", item.id.split(" › ")[0]), `${item.id} has the wrong file`);
    }
    assert.equal(b.children.get("b.test.js › pinned bug").description, "skipped: CR #5");
    assert.equal(a.children.get("a.test.js › first").description, undefined, "a runnable test was marked as skipped");
    assert.deepEqual(env.errors, []);
});

test("discovery reports a runner that cannot be started and shows no stale tests", async (t) => {
    let first = true;
    const env = setup(t, {
        script: () => {
            if (first) { first = false; return { stdout: [ev({ type: "list", tests: LISTED })], code: 0 }; }
            return { error: Object.assign(new Error("spawn cjs ENOENT"), { code: "ENOENT" }) };
        },
    });
    await env.discover();
    await env.discover();
    assert.deepEqual(env.errors, ['cjs tests: could not start "cjs": spawn cjs ENOENT']);
    assert.deepEqual(itemIds(env.controller.items), [], "tests from the previous discovery are still shown");
});

test("discovery reports a runner that crashes while loading the tests", async (t) => {
    const env = setup(t, { script: () => ({ stdout: [ev({ type: "crash", message: "SyntaxError: bad.test.js" })], code: 1 }) });
    await env.discover();
    assert.deepEqual(env.errors, ["cjs tests: the runner failed to load the tests: SyntaxError: bad.test.js"]);
    assert.deepEqual(itemIds(env.controller.items), []);
});

test("discovery reports a runner that exits without listing, with its stderr", async (t) => {
    const env = setup(t, { script: () => ({ stdout: ["something else"], stderr: ["run.js: unknown option --list"], code: 2 }) });
    await env.discover();
    assert.deepEqual(env.errors, ["cjs tests: the runner exited with code 2 without listing tests: run.js: unknown option --list"]);
});

test("discovery finds nothing and reports nothing when no workspace folder has the runner", async (t) => {
    const env = setup(t, { config: { runner: "elsewhere/run.js" } });
    await env.discover();
    assert.deepEqual(env.spawn.calls, []);
    assert.deepEqual(itemIds(env.controller.items), []);
    assert.deepEqual(env.errors, []);
});

test("the cjsTests.command setting picks the interpreter", async (t) => {
    const env = setup(t, { config: { command: "gjs" } });
    await env.discover();
    assert.equal(env.spawn.calls[0].command, "gjs");
});

test("running everything passes no --id and maps every event to its test", async (t) => {
    const env = setup(t, {
        script: listThen(() => ({
            stdout: [
                ev({ type: "info", appletJs: "/x/applet.js" }),
                ev({ type: "start", id: "a.test.js › first" }),
                ev({ type: "pass", id: "a.test.js › first", ms: 12 }),
                "a line the test printed",
                ev({ type: "start", id: "a.test.js › second" }),
                ev({ type: "fail", id: "a.test.js › second", ms: 34, failures: ["expected 1", "expected 2"] }),
                ev({ type: "skip", id: "b.test.js › pinned bug", reason: "CR #5" }),
                ev({ type: "summary", passed: 1, failed: 1, skipped: 1, total: 3, seconds: 0.1 }),
            ],
            stderr: ["a warning on stderr"],
            code: 1,
        })),
    });
    await env.discover();
    await runProfile(env)({ include: undefined, exclude: [] }, cancellationToken());

    const run = env.runs[0];
    assert.deepEqual(env.spawn.calls[1].args, ["-m", RUNNER, "--json"]);
    assert.deepEqual(run.events.filter((e) => e.type !== "enqueued").map((e) => [e.type, e.id]), [
        ["started", "a.test.js › first"],
        ["passed", "a.test.js › first"],
        ["started", "a.test.js › second"],
        ["failed", "a.test.js › second"],
        ["skipped", "b.test.js › pinned bug"],
    ]);
    assert.equal(run.events.find((e) => e.type === "passed").args[0], 12, "pass duration lost");
    const failed = run.events.find((e) => e.type === "failed");
    assert.deepEqual(failed.args[0].map((m) => m.message), ["expected 1", "expected 2"]);
    assert.equal(failed.args[1], 34, "fail duration lost");
    assert.deepEqual(run.events.filter((e) => e.type === "errored"), [], "a reported test was also marked as errored");
    assert.deepEqual(run.output, ["a line the test printed\r\n", "a warning on stderr\r\n"]);
    assert.equal(run.ended, true);
});

test("running a selection passes exactly its ids and enqueues only those tests", async (t) => {
    const env = setup(t, {
        script: listThen(() => ({ stdout: [ev({ type: "start", id: "a.test.js › second" }), ev({ type: "pass", id: "a.test.js › second", ms: 1 })], code: 0 })),
    });
    await env.discover();
    const second = env.controller.items.get("file:a.test.js").children.get("a.test.js › second");
    await runProfile(env)({ include: [second], exclude: [] }, cancellationToken());
    assert.deepEqual(env.spawn.calls[1].args, ["-m", RUNNER, "--json", "--id", "a.test.js › second"]);
    assert.deepEqual(env.runs[0].events.map((e) => [e.type, e.id]), [["enqueued", "a.test.js › second"], ["started", "a.test.js › second"], ["passed", "a.test.js › second"]]);
});

test("running a file runs its tests, minus the excluded ones", async (t) => {
    const env = setup(t, { script: listThen(() => ({ stdout: [], code: 0 })) });
    await env.discover();
    const fileA = env.controller.items.get("file:a.test.js");
    await runProfile(env)({ include: [fileA], exclude: [fileA.children.get("a.test.js › first")] }, cancellationToken());
    assert.deepEqual(env.spawn.calls[1].args, ["-m", RUNNER, "--json", "--id", "a.test.js › second"]);
});

test("a runner crash marks the unreported tests as errored and keeps the reported results", async (t) => {
    const env = setup(t, {
        script: listThen(() => ({
            stdout: [ev({ type: "start", id: "a.test.js › first" }), ev({ type: "pass", id: "a.test.js › first", ms: 5 }), ev({ type: "crash", message: "Error: boom" })],
            code: 1,
        })),
    });
    await env.discover();
    await runProfile(env)({ include: undefined, exclude: [] }, cancellationToken());
    const run = env.runs[0];
    assert.deepEqual(run.events.filter((e) => e.type === "passed").map((e) => e.id), ["a.test.js › first"]);
    const errored = run.events.filter((e) => e.type === "errored");
    assert.deepEqual(errored.map((e) => e.id), ["a.test.js › second", "b.test.js › pinned bug"]);
    for (const e of errored) assert.equal(e.args[0].message, "the runner crashed: Error: boom", `${e.id} has the wrong reason`);
    assert.equal(run.ended, true);
});

test("a runner that exits early without a crash event reports its exit code", async (t) => {
    const env = setup(t, { script: listThen(() => ({ stdout: [], code: 139 })) });
    await env.discover();
    await runProfile(env)({ include: undefined, exclude: [] }, cancellationToken());
    const errored = env.runs[0].events.filter((e) => e.type === "errored");
    assert.equal(errored.length, 3);
    for (const e of errored) assert.equal(e.args[0].message, "the runner exited with code 139 before reporting this test", e.id);
});

test("a runner that cannot be started errors every requested test with the reason", async (t) => {
    const env = setup(t, { script: listThen(() => ({ error: new Error("spawn cjs ENOENT") })) });
    await env.discover();
    await runProfile(env)({ include: undefined, exclude: [] }, cancellationToken());
    const run = env.runs[0];
    const errored = run.events.filter((e) => e.type === "errored");
    assert.deepEqual(errored.map((e) => e.id), LISTED.map((l) => l.id));
    for (const e of errored) assert.equal(e.args[0].message, 'could not start "cjs": spawn cjs ENOENT', e.id);
    assert.deepEqual(run.events.filter((e) => ["passed", "failed", "skipped"].includes(e.type)), []);
    assert.equal(run.ended, true, "the run was left open");
});

test("a malformed event is reported as an error instead of a silently empty run", async (t) => {
    const env = setup(t, { script: listThen(() => ({ stdout: [`${EVENT_PREFIX}{"type":"pass","id":`], code: 0 })) });
    await env.discover();
    await runProfile(env)({ include: undefined, exclude: [] }, cancellationToken());
    const errored = env.runs[0].events.filter((e) => e.type === "errored");
    assert.equal(errored.length, 3);
    assert.match(errored[0].args[0].message, /^the runner crashed: malformed runner event: \{"type":"pass","id": \(/);
});

test("cancelling kills the runner and skips the unreported tests instead of erroring them", async (t) => {
    const env = setup(t, { script: listThen(() => ({ hang: true, stdout: [ev({ type: "start", id: "a.test.js › first" }), ev({ type: "pass", id: "a.test.js › first", ms: 2 })] })) });
    await env.discover();
    const token = cancellationToken();
    const running = runProfile(env)({ include: undefined, exclude: [] }, token);
    await new Promise((r) => setTimeout(r, 20));
    token.cancel();
    await running;
    const run = env.runs[0];
    assert.equal(env.spawn.children[1].killed, true, "the runner was not killed");
    assert.deepEqual(run.events.filter((e) => e.type === "passed").map((e) => e.id), ["a.test.js › first"]);
    assert.deepEqual(run.events.filter((e) => e.type === "skipped").map((e) => e.id), ["a.test.js › second", "b.test.js › pinned bug"]);
    assert.deepEqual(run.events.filter((e) => e.type === "errored"), [], "a cancelled run was reported as errors");
});

test("editing a test file re-discovers the tests (debounced)", async (t) => {
    const env = setup(t);
    assert.deepEqual(env.watchers.map((w) => w.pattern.pattern), env.folders.map(() => "tests/js/**/*.js"), "one watcher per workspace folder");
    await env.discover();
    const before = env.spawn.calls.length;
    const watcher = env.watchers[1];
    watcher.handlers.change();
    watcher.handlers.create();
    watcher.handlers.delete();
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(env.spawn.calls.length, before + 1, "three file events in a row must trigger a single re-discovery");
});
