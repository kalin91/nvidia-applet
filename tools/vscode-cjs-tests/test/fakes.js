"use strict";
// Test doubles for the controller: a recording stand-in for the parts of the vscode API it uses,
// a scripted child_process.spawn, and a cancellation token.
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");

/** Mirrors vscode.TestItemCollection: keyed by id, iterated with forEach, has .size. */
class TestItemCollection {
    constructor() {
        this.map = new Map();
    }
    get size() {
        return this.map.size;
    }
    add(item) {
        this.map.set(item.id, item);
    }
    replace(items) {
        this.map = new Map(items.map((i) => [i.id, i]));
    }
    forEach(fn) {
        this.map.forEach((i) => fn(i));
    }
    get(id) {
        return this.map.get(id);
    }
}

/**
 * Builds a fake vscode module.
 *
 * @param {object} [options]
 * @param {string[]} [options.folders] - Workspace folder paths, in order.
 * @param {object} [options.config] - cjsTests.* settings to override (e.g. { command: "gjs" }).
 * @returns {object} `vscode` plus recorders: errors (error notifications), runs (one recorder per
 *   test run), watchers, and controller() for the created controller.
 */
function fakeVscode({ folders = [], config = {} } = {}) {
    const errors = [];
    const runs = [];
    const watchers = [];
    let controller = null;
    const vscode = {
        TestRunProfileKind: { Run: 1 },
        Range: class {
            constructor(startLine, startCharacter, endLine, endCharacter) {
                Object.assign(this, { startLine, startCharacter, endLine, endCharacter });
            }
        },
        TestMessage: class {
            constructor(message) {
                this.message = message;
            }
        },
        Uri: { file: (fsPath) => ({ fsPath }) },
        RelativePattern: class {
            constructor(base, pattern) {
                Object.assign(this, { base, pattern });
            }
        },
        window: { showErrorMessage: (message) => errors.push(message) },
        workspace: {
            workspaceFolders: folders.map((fsPath) => ({ uri: { fsPath } })),
            getConfiguration: (section) => ({
                get: (key, fallback) => (section === "cjsTests" && key in config ? config[key] : fallback),
            }),
            createFileSystemWatcher: (pattern) => {
                const watcher = {
                    pattern,
                    handlers: {},
                    onDidChange(fn) { this.handlers.change = fn; },
                    onDidCreate(fn) { this.handlers.create = fn; },
                    onDidDelete(fn) { this.handlers.delete = fn; },
                    dispose() {},
                };
                watchers.push(watcher);
                return watcher;
            },
        },
        tests: {
            createTestController: (id, label) => {
                controller = {
                    id,
                    label,
                    items: new TestItemCollection(),
                    profiles: [],
                    createTestItem: (itemId, itemLabel, uri) => ({ id: itemId, label: itemLabel, uri, children: new TestItemCollection() }),
                    createRunProfile(name, kind, handler, isDefault) {
                        this.profiles.push({ name, kind, handler, isDefault });
                    },
                    createTestRun: (request) => {
                        const run = runRecorder(request);
                        runs.push(run);
                        return run;
                    },
                    dispose() {},
                };
                return controller;
            },
        },
    };
    return { vscode, errors, runs, watchers, controller: () => controller };
}

/** Records every TestRun call as { type, id, args } in call order. */
function runRecorder(request) {
    const events = [];
    const output = [];
    const record = (type) => (item, ...args) => events.push({ type, id: item.id, args });
    return {
        request,
        events,
        output,
        ended: false,
        enqueued: record("enqueued"),
        started: record("started"),
        passed: record("passed"),
        failed: record("failed"),
        skipped: record("skipped"),
        errored: record("errored"),
        appendOutput: (text) => output.push(text),
        end() {
            this.ended = true;
        },
    };
}

/**
 * Builds a spawn() whose child plays a script. Every call is recorded in `calls`.
 *
 * @param {(call: {command: string, args: string[], options: object}) => object} script - Returns,
 *   per call: { stdout: string[], stderr: string[], code: number } or { error: Error } (the
 *   command could not be started), or { hang: true } (never exits until killed).
 * @returns {Function} The spawn function, with `.calls` and `.children`.
 */
function scriptedSpawn(script) {
    const calls = [];
    const children = [];
    const spawn = (command, args, options) => {
        const call = { command, args, options };
        calls.push(call);
        const plan = script(call);
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.killed = false;
        child.kill = () => {
            child.killed = true;
            child.stdout.end();
            child.stderr.end();
            setImmediate(() => child.emit("close", null));
        };
        children.push(child);
        setImmediate(() => {
            if (plan.error) return child.emit("error", plan.error);
            if (plan.hang) {
                for (const line of plan.stdout || []) child.stdout.write(`${line}\n`);
                return;
            }
            // Written in odd-sized chunks so line reassembly is exercised too
            const text = (plan.stdout || []).map((l) => `${l}\n`).join("");
            for (let i = 0; i < text.length; i += 7) child.stdout.write(text.slice(i, i + 7));
            for (const line of plan.stderr || []) child.stderr.write(`${line}\n`);
            child.stdout.end();
            child.stderr.end();
            setImmediate(() => child.emit("close", plan.code ?? 0));
        });
        return child;
    };
    spawn.calls = calls;
    spawn.children = children;
    return spawn;
}

/** A cancellation token whose cancel() fires the registered listeners. */
function cancellationToken() {
    const listeners = [];
    return {
        isCancellationRequested: false,
        onCancellationRequested(fn) {
            listeners.push(fn);
            return { dispose() {} };
        },
        cancel() {
            this.isCancellationRequested = true;
            listeners.forEach((fn) => fn());
        },
    };
}

module.exports = { fakeVscode, scriptedSpawn, cancellationToken };
