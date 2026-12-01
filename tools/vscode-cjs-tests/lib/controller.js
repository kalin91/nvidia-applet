"use strict";
// Test Explorer integration for the cjs runner (tests/js/run.js).
//
// The vscode API and the process/file helpers are injected, so test/controller.test.js can
// drive the real logic with fakes; extension.js only wires the real ones in.
const path = require("node:path");
const { parseEventLine, findTestLine, lineSplitter } = require("./protocol");

const CONTROLLER_ID = "cjsTests";

/**
 * Creates the test controller and everything that keeps it up to date.
 *
 * @param {object} vscode - The vscode API.
 * @param {object} deps - Injected helpers.
 * @param {Function} deps.spawn - child_process.spawn-compatible.
 * @param {(file: string) => string} deps.readFile - Reads a UTF-8 file.
 * @param {(file: string) => boolean} deps.exists - Whether a path exists.
 * @returns {{controller: object, discover: () => Promise<void>, disposables: object[]}} The
 *   controller, its discovery function (also bound to the refresh button) and what to dispose.
 */
function createCjsTestController(vscode, { spawn, readFile, exists }) {
    const controller = vscode.tests.createTestController(CONTROLLER_ID, "cjs tests (applet.js)");
    const disposables = [controller];
    /** Test id ("<file> › <name>") -> TestItem, rebuilt by every discovery. */
    let testsById = new Map();

    const settings = () => {
        const config = vscode.workspace.getConfiguration("cjsTests");
        return { command: config.get("command", "cjs"), runner: config.get("runner", "tests/js/run.js") };
    };

    /** The first workspace folder that contains the runner (the workspace may have others). */
    const findRoot = () => {
        const { runner } = settings();
        const folder = (vscode.workspace.workspaceFolders || []).find((f) => exists(path.join(f.uri.fsPath, runner)));
        return folder ? folder.uri.fsPath : null;
    };

    /**
     * Starts the runner and streams its output.
     *
     * @returns {Promise<{code: number|null, error: Error|null}>} Resolves once the process is
     *   gone; `error` is set when it could not be started at all (e.g. cjs not installed).
     */
    const runRunner = (root, args, { onLine, onStderr, token }) => new Promise((resolve) => {
        const { command, runner } = settings();
        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            if (cancel) cancel.dispose();
            resolve(result);
        };
        const child = spawn(command, ["-m", runner, ...args], { cwd: root });
        const cancel = token ? token.onCancellationRequested(() => child.kill()) : null;
        const out = lineSplitter(onLine);
        const err = lineSplitter(onStderr);
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk) => out.push(chunk));
        child.stderr.on("data", (chunk) => err.push(chunk));
        // 'error' covers a command that cannot be started; 'close' may never follow it
        child.on("error", (error) => finish({ code: null, error }));
        child.on("close", (code) => {
            out.end();
            err.end();
            finish({ code, error: null });
        });
    });

    /** Lists the tests with `--list --json`; rejects with the reason the runner gave. */
    async function listTests(root) {
        let listed = null;
        let crash = null;
        const stderr = [];
        const { code, error } = await runRunner(root, ["--list", "--json"], {
            onLine: (line) => {
                const event = parseEventLine(line);
                if (event && event.type === "list") listed = event.tests;
                else if (event && event.type === "crash") crash = event.message;
            },
            onStderr: (line) => stderr.push(line),
        });
        const { command } = settings();
        if (error) throw new Error(`could not start "${command}": ${error.message}`);
        if (crash) throw new Error(`the runner failed to load the tests: ${crash}`);
        if (code !== 0 || !listed) throw new Error(`the runner exited with code ${code} without listing tests${stderr.length ? `: ${stderr.join(" ")}` : ""}`);
        return listed;
    }

    /** Rebuilds the test tree: one item per test file, one child per test. */
    async function discover() {
        const root = findRoot();
        if (!root) {
            controller.items.replace([]);
            testsById = new Map();
            return;
        }
        let listed;
        try {
            listed = await listTests(root);
        } catch (e) {
            controller.items.replace([]);
            testsById = new Map();
            vscode.window.showErrorMessage(`cjs tests: ${e.message}`);
            return;
        }
        const testsDir = path.join(root, path.dirname(settings().runner));
        const fileItems = new Map();
        const sources = new Map();
        const byId = new Map();
        for (const t of listed) {
            const filePath = path.join(testsDir, t.file);
            const uri = vscode.Uri.file(filePath);
            let fileItem = fileItems.get(t.file);
            if (!fileItem) {
                fileItem = controller.createTestItem(`file:${t.file}`, t.file, uri);
                fileItems.set(t.file, fileItem);
                sources.set(t.file, safeRead(filePath));
            }
            const item = controller.createTestItem(t.id, t.name, uri);
            const source = sources.get(t.file);
            const line = source === null ? null : findTestLine(source, t.name);
            if (line !== null) item.range = new vscode.Range(line, 0, line, 0);
            if (t.skip) item.description = `skipped: ${t.skip}`;
            fileItem.children.add(item);
            byId.set(t.id, item);
        }
        controller.items.replace([...fileItems.values()]);
        testsById = byId;
    }

    const safeRead = (file) => {
        try {
            return readFile(file);
        } catch {
            return null; // no ▶ in the gutter for this file, but its tests still run
        }
    };

    /** The tests a run request covers, without the excluded ones. */
    function leavesOf(request) {
        const excluded = new Set((request.exclude || []).map((i) => i.id));
        const roots = request.include || [...collect(controller.items)];
        const leaves = [];
        const visit = (item) => {
            if (excluded.has(item.id)) return;
            if (item.children.size === 0) leaves.push(item);
            else for (const child of collect(item.children)) visit(child);
        };
        roots.forEach(visit);
        return leaves;
    }

    async function runHandler(request, token) {
        const run = controller.createTestRun(request);
        const root = findRoot();
        const leaves = leavesOf(request);
        leaves.forEach((item) => run.enqueued(item));
        const runEverything = !request.include && !(request.exclude && request.exclude.length);
        const args = ["--json", ...(runEverything ? [] : leaves.flatMap((item) => ["--id", item.id]))];
        const reported = new Set();
        let crash = null;
        const output = (line) => run.appendOutput(`${line}\r\n`);

        const { code, error } = root
            ? await runRunner(root, args, {
                token,
                onStderr: output,
                onLine: (line) => {
                    let event;
                    try {
                        event = parseEventLine(line);
                    } catch (e) {
                        crash = e.message;
                        return;
                    }
                    if (!event) return output(line);
                    if (event.type === "crash") crash = event.message;
                    const item = event.id === undefined ? null : testsById.get(event.id);
                    if (!item) return;
                    if (event.type === "start") run.started(item);
                    else if (event.type === "pass") run.passed(item, event.ms);
                    else if (event.type === "fail") run.failed(item, event.failures.map((m) => new vscode.TestMessage(m)), event.ms);
                    else if (event.type === "skip") run.skipped(item);
                    if (event.type !== "start") reported.add(item.id);
                },
            })
            : { code: null, error: new Error("no workspace folder contains the test runner") };

        // Every requested test gets a result, so a crash never looks like a clean, empty run
        for (const item of leaves) {
            if (reported.has(item.id)) continue;
            if (token.isCancellationRequested) run.skipped(item);
            else run.errored(item, new vscode.TestMessage(notRunReason({ code, error, crash, command: settings().command })));
        }
        run.end();
    }

    controller.resolveHandler = async (item) => {
        if (!item) await discover();
    };
    controller.refreshHandler = () => discover();
    controller.createRunProfile("Run", vscode.TestRunProfileKind.Run, runHandler, true);

    // Re-discover when test files change (debounced: a save can fire several events)
    let timer = null;
    const scheduleDiscover = () => {
        clearTimeout(timer);
        timer = setTimeout(() => discover(), 300);
    };
    for (const folder of vscode.workspace.workspaceFolders || []) {
        const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, "tests/js/**/*.js"));
        watcher.onDidChange(scheduleDiscover);
        watcher.onDidCreate(scheduleDiscover);
        watcher.onDidDelete(scheduleDiscover);
        disposables.push(watcher);
    }
    disposables.push({ dispose: () => clearTimeout(timer) });

    return { controller, discover, disposables };
}

/** Why a requested test has no result, from the most to the least specific cause. */
function notRunReason({ code, error, crash, command }) {
    if (error) return `could not start "${command}": ${error.message}`;
    if (crash) return `the runner crashed: ${crash}`;
    return `the runner exited with code ${code} before reporting this test`;
}

/** Iterates a vscode TestItemCollection (it is not an array). */
function collect(collection) {
    const items = [];
    collection.forEach((item) => items.push(item));
    return items;
}

module.exports = { createCjsTestController, CONTROLLER_ID };
