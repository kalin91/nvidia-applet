# cjs Tests (nvidia-applet)

A local VS Code extension that shows the applet's JS test suite (`tests/js`, run by `cjs`) in the
Test Explorer, with a ▶ next to every test in the editor.

The suite runs the real `applet.js` under `cjs`, so no Node-based test framework (and therefore no
existing Test Explorer adapter) can run it. This extension talks to the suite's own runner through
a small protocol:

| Runner call | Used for |
| --- | --- |
| `cjs -m tests/js/run.js --list --json` | Discovery: one `list` event with every test |
| `cjs -m tests/js/run.js --json [--id "<file> › <name>"]...` | Runs: `start` / `pass` / `fail` / `skip` / `crash` events |

Every machine-readable line starts with `@@cjs-test ` followed by one JSON object; any other line is
the tests' own output and appears in the Test Results panel.

## Install

From the repository root:

```bash
npm run vscode-ext:install
```

It packages the extension into a `.vsix` and installs it with `code --install-extension`. Re-run
it after changing the extension. Reload the window afterwards.

**VS Code profiles:** extensions are installed per profile, and `code --install-extension` uses the
default one. If the workspace opens in another profile (the tests do not show up after a reload),
name it:

```bash
VSCODE_PROFILE=Python npm run vscode-ext:install
```

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `cjsTests.command` | `cjs` | Interpreter for the runner (`gjs` also works outside Cinnamon) |
| `cjsTests.runner` | `tests/js/run.js` | Runner path, relative to the workspace folder that contains it |

## Development

The logic lives in `lib/` with the vscode API injected, so `test/` drives it with fakes (and one
file against the real runner) using Node's built-in test runner:

```bash
npm run test:vscode-ext
```
