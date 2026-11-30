// Evaluates the REAL applet.js outside Cinnamon. Only the Cinnamon-private pieces are stubbed:
// imports.ui (the applet framework), the `global` logger, St/Clutter (Cinnamon-only typelibs) and
// gettext (identity, so assertions do not depend on the machine's locale).
//
// APPLET_JS=<path> runs the suite against another copy of applet.js (used for mutation testing);
// settings-schema.json is read from the same directory.
import GLib from "gi://GLib";
import Gio from "gi://Gio";
import Pango from "gi://Pango";
import PangoCairo from "gi://PangoCairo";

const HERE = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
export const REPO_ROOT = GLib.canonicalize_filename(`${HERE}/../../..`, null);
export const FIXTURES_DIR = GLib.canonicalize_filename(`${HERE}/../fixtures`, null);
export const APPLET_JS = GLib.getenv("APPLET_JS") || `${REPO_ROOT}/files/nvidia-monitor@kalin91/applet.js`;
export const SCHEMA_JSON = `${GLib.path_get_dirname(APPLET_JS)}/settings-schema.json`;

// Top-level names of applet.js the tests use. A name the file no longer defines comes back as
// undefined instead of failing the whole load, so a mutated copy still runs the other tests.
const EXPORTED_NAMES = ["NvidiaMonitorApplet", "parseMetric", "parseGpuList", "findDataLine", "SMI_QUERY_FIELDS", "SMI_TIMEOUT_MS"];

export function readText(path) {
    return new TextDecoder("utf-8").decode(GLib.file_get_contents(path)[1]);
}

/**
 * Evaluates a fresh copy of applet.js. Each call gets its own module state and its own log
 * recorders, so tests cannot leak into each other.
 *
 * @returns {{exports: object, source: string, logs: string[], errors: string[]}}
 *   `errors` collects global.logError() calls, `logs` collects global.log() calls.
 */
export function loadApplet() {
    const source = readText(APPLET_JS);
    const errors = [];
    const logs = [];
    const fakeGlobal = {
        log: (msg) => logs.push(String(msg)),
        logError: (msg) => errors.push(String(msg)),
    };
    const fakeImports = {
        ui: {
            applet: { Applet: class {}, AllowedLayout: { BOTH: 0 } },
            settings: {}, popupMenu: {}, main: {}, modalDialog: {},
        },
        // A Proxy over imports.gi would trip its lazy loader for St, so this is a plain object
        gi: { GLib, Gio, Pango, PangoCairo, St: {}, Clutter: {} },
        gettext: { bindtextdomain() {}, dgettext: (_domain, str) => str },
    };
    const returns = EXPORTED_NAMES.map((n) => `${n}: typeof ${n} === "undefined" ? undefined : ${n}`).join(", ");
    const exports = new Function("imports", "global", `${source}\nreturn { ${returns} };`)(fakeImports, fakeGlobal);
    return { exports, source, logs, errors };
}

/** The settings schema next to the applet under test. */
export function loadSchema() {
    return JSON.parse(readText(SCHEMA_JSON));
}

/** The GPU fixture shared with the fake nvidia-smi. */
export function loadGpuFixture() {
    return JSON.parse(readText(`${FIXTURES_DIR}/gpus.json`));
}
