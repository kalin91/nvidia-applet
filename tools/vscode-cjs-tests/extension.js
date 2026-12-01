"use strict";
// Entry point: wires the real vscode API, child_process and fs into the controller.
const vscode = require("vscode");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const { createCjsTestController } = require("./lib/controller");

function activate(context) {
    const { disposables } = createCjsTestController(vscode, {
        spawn,
        readFile: (file) => fs.readFileSync(file, "utf8"),
        exists: (file) => fs.existsSync(file),
    });
    context.subscriptions.push(...disposables);
}

function deactivate() {}

module.exports = { activate, deactivate };
