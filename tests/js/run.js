// Dependency-free test runner for the applet, on cjs (Cinnamon's GJS).
//
//   cjs -m tests/js/run.js [name-filter]
//   APPLET_JS=/path/to/applet.js cjs -m tests/js/run.js   # run against another copy
//   cjs -m tests/js/run.js --list --json                  # machine-readable listing
//   cjs -m tests/js/run.js --json [--id "<file> › <name>"]...   # machine-readable run
//
// The --json/--list/--id protocol is what the VS Code extension in tools/vscode-cjs-tests uses
// (see lib/cli.js).
//
// Discovers tests/js/**/*.test.js, runs every test sequentially on a GLib main loop (async tests
// yield to it), gives each test a fresh temp dir and fake nvidia-smi environment, prints
// PASS/FAIL/SKIP per test with the failed assertion messages, and exits non-zero on failure.
import GLib from "gi://GLib";
import Gio from "gi://Gio";
import System from "system";
import { registeredTests, setCurrentFile, TestContext } from "./lib/harness.js";
import { FAKE_SMI_VARS } from "./lib/fake-smi.js";
import { APPLET_JS } from "./lib/loader.js";
import { assertUniqueIds, eventLine, parseArgs, selectTests, testId } from "./lib/cli.js";

const HERE = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const TEST_TIMEOUT_MS = 20000;
let opts;
try {
    opts = parseArgs(System.programArgs);
} catch (e) {
    printerr(`run.js: ${e.message}`);
    System.exit(2);
}
// In --json mode only events are printed by the runner; anything else is the tests' own output
const emit = (event) => print(eventLine(event));
const human = (text) => { if (!opts.json) print(text); };

function findTestFiles(dir) {
    const found = [];
    const enumerator = Gio.File.new_for_path(dir).enumerate_children("standard::name,standard::type", Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = enumerator.next_file(null))) {
        const path = `${dir}/${info.get_name()}`;
        if (info.get_file_type() === Gio.FileType.DIRECTORY) found.push(...findTestFiles(path));
        else if (info.get_name().endsWith(".test.js")) found.push(path);
    }
    return found.sort();
}

function removeTree(path) {
    const file = Gio.File.new_for_path(path);
    if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
        const enumerator = file.enumerate_children("standard::name", Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let info;
        while ((info = enumerator.next_file(null))) removeTree(`${path}/${info.get_name()}`);
    }
    file.delete(null);
}

function withTimeout(promise, ms) {
    let id;
    const timeout = new Promise((_resolve, reject) => {
        id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            reject(new Error(`test timed out after ${ms} ms`));
            return GLib.SOURCE_REMOVE;
        });
    });
    return Promise.race([promise, timeout]).finally(() => GLib.source_remove(id));
}

async function main() {
    for (const path of findTestFiles(HERE)) {
        setCurrentFile(path.slice(HERE.length + 1));
        await import(`file://${path}`);
    }
    assertUniqueIds(registeredTests());
    const tests = selectTests(registeredTests(), opts);
    if (opts.list) {
        if (opts.json) emit({ type: "list", tests: tests.map((t) => ({ id: testId(t), file: t.file, name: t.name, skip: t.skip })) });
        else for (const t of tests) print(testId(t) + (t.skip ? `  [skip: ${t.skip}]` : ""));
        return true;
    }
    if (opts.json) emit({ type: "info", appletJs: APPLET_JS });
    human(`applet under test: ${APPLET_JS}\n`);

    let passed = 0, failed = 0, skipped = 0;
    const started = GLib.get_monotonic_time();
    for (const { name, fn, file, skip } of tests) {
        const label = testId({ file, name });
        if (skip) {
            skipped++;
            if (opts.json) emit({ type: "skip", id: label, reason: skip });
            human(`SKIP  ${label}\n        reason: ${skip}`);
            continue;
        }
        if (opts.json) emit({ type: "start", id: label });
        for (const v of FAKE_SMI_VARS) GLib.unsetenv(v);
        const tmpDir = GLib.dir_make_tmp("nvidia-applet-test-XXXXXX");
        GLib.setenv("FAKE_SMI_LOG", `${tmpDir}/calls.log`, true);
        const ctx = new TestContext(tmpDir);
        const t0 = GLib.get_monotonic_time();
        try {
            await withTimeout(Promise.resolve().then(() => fn(ctx)), TEST_TIMEOUT_MS);
        } catch (e) {
            ctx.failures.push(`threw ${e}\n${e.stack ?? ""}`);
        }
        const ms = Math.round((GLib.get_monotonic_time() - t0) / 1000);
        try { removeTree(tmpDir); } catch (e) { print(`warning: could not remove ${tmpDir}: ${e.message}`); }
        if (ctx.failures.length) {
            failed++;
            if (opts.json) emit({ type: "fail", id: label, ms, failures: ctx.failures });
            human(`FAIL  ${label} (${ms} ms)`);
            for (const f of ctx.failures) human(`      ✗ ${f}`);
        } else {
            passed++;
            if (opts.json) emit({ type: "pass", id: label, ms });
            human(`PASS  ${label} (${ms} ms)`);
        }
    }
    for (const v of FAKE_SMI_VARS) GLib.unsetenv(v);
    const total = ((GLib.get_monotonic_time() - started) / 1e6).toFixed(1);
    if (opts.json) emit({ type: "summary", passed, failed, skipped, total: tests.length, seconds: Number(total) });
    human(`\n${passed} passed, ${failed} failed, ${skipped} skipped (${tests.length} tests, ${total} s)`);
    if (!tests.length) human(`no tests match "${opts.filter}"`);
    return failed === 0 && tests.length > 0;
}

const loop = new GLib.MainLoop(null, false);
let ok = false;
main().then((result) => { ok = result; }, (e) => {
    if (opts.json) emit({ type: "crash", message: `${e}`, stack: e.stack ?? "" });
    else print(`runner crashed: ${e}\n${e.stack}`);
}).finally(() => loop.quit());
loop.run();
System.exit(ok ? 0 : 1);
