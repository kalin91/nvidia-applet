// Dependency-free test runner for the applet, on cjs (Cinnamon's GJS).
//
//   cjs -m tests/js/run.js [name-filter]
//   APPLET_JS=/path/to/applet.js cjs -m tests/js/run.js   # run against another copy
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

const HERE = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const TEST_TIMEOUT_MS = 20000;
const filter = System.programArgs[0] ?? "";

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
    const tests = registeredTests().filter((t) => `${t.file} ${t.name}`.includes(filter));
    print(`applet under test: ${APPLET_JS}\n`);

    let passed = 0, failed = 0, skipped = 0;
    const started = GLib.get_monotonic_time();
    for (const { name, fn, file, skip } of tests) {
        const label = `${file} › ${name}`;
        if (skip) {
            skipped++;
            print(`SKIP  ${label}\n        reason: ${skip}`);
            continue;
        }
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
            print(`FAIL  ${label} (${ms} ms)`);
            for (const f of ctx.failures) print(`      ✗ ${f}`);
        } else {
            passed++;
            print(`PASS  ${label} (${ms} ms)`);
        }
    }
    for (const v of FAKE_SMI_VARS) GLib.unsetenv(v);
    const total = ((GLib.get_monotonic_time() - started) / 1e6).toFixed(1);
    print(`\n${passed} passed, ${failed} failed, ${skipped} skipped (${tests.length} tests, ${total} s)`);
    if (!tests.length) print(`no tests match "${filter}"`);
    return failed === 0 && tests.length > 0;
}

const loop = new GLib.MainLoop(null, false);
let ok = false;
main().then((result) => { ok = result; }, (e) => { print(`runner crashed: ${e}\n${e.stack}`); }).finally(() => loop.quit());
loop.run();
System.exit(ok ? 0 : 1);
