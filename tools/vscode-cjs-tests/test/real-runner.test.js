"use strict";
// End to end against the real tests/js/run.js: the controller with the real spawn and file
// system, so a change in the runner's protocol or in the test files is caught here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { createCjsTestController } = require("../lib/controller");
const { parseEventLine } = require("../lib/protocol");
const { fakeVscode, cancellationToken } = require("./fakes");

const REPO_ROOT = path.resolve(__dirname, "../../..");
const RUNNER = "tests/js/run.js";
const hasCjs = spawnSync("cjs", ["--version"]).status === 0;
const skip = hasCjs ? false : "cjs is not installed";

function realController(t) {
    const fake = fakeVscode({ folders: [REPO_ROOT] });
    const ctl = createCjsTestController(fake.vscode, {
        spawn,
        readFile: (f) => fs.readFileSync(f, "utf8"),
        exists: (f) => fs.existsSync(f),
    });
    t.after(() => ctl.disposables.forEach((d) => d.dispose()));
    return { ...fake, ...ctl };
}

/** What the runner itself lists: the source of truth the extension must reproduce. */
function runnerListing() {
    const out = spawnSync("cjs", ["-m", RUNNER, "--list", "--json"], { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(out.status, 0, `run.js --list failed: ${out.stderr}`);
    return out.stdout.split("\n").map(parseEventLine).find((e) => e && e.type === "list").tests;
}

const leaves = (controller) => {
    const found = [];
    controller.items.forEach((file) => file.children.forEach((item) => found.push(item)));
    return found;
};

test("discovery shows every test the runner lists, each with its line in the editor", { skip }, async (t) => {
    const env = realController(t);
    await env.discover();
    const listed = runnerListing();
    const items = leaves(env.controller);
    assert.deepEqual(items.map((i) => i.id), listed.map((l) => l.id));
    for (const item of items) {
        assert.ok(item.range, `${item.id} has no line, so the editor shows no ▶ for it`);
        const source = fs.readFileSync(item.uri.fsPath, "utf8").split("\n")[item.range.startLine];
        assert.match(source, /\btest(\.skip)?\(/, `${item.id} points at a line without its test() call: ${source}`);
    }
    for (const l of listed.filter((x) => x.skip)) {
        assert.equal(items.find((i) => i.id === l.id).description, `skipped: ${l.skip}`, l.id);
    }
    assert.deepEqual(env.errors, []);
});

test("running one real test by id runs only that test and reports it as passed", { skip }, async (t) => {
    const env = realController(t);
    await env.discover();
    const target = leaves(env.controller).find((i) => i.id.startsWith("parsing.test.js › "));
    await env.controller.profiles[0].handler({ include: [target], exclude: [] }, cancellationToken());
    const run = env.runs[0];
    const results = run.events.filter((e) => e.type !== "enqueued");
    assert.deepEqual(results.map((e) => [e.type, e.id]), [["started", target.id], ["passed", target.id]]);
});
