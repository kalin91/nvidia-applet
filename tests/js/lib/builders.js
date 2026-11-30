// Builders: one place that knows how to put an NvidiaMonitorApplet into a testable state.
import GLib from "gi://GLib";
import { FIXTURES_DIR, loadApplet, loadGpuFixture, loadSchema } from "./loader.js";

export const FAKE_SMI = `${FIXTURES_DIR}/fake-nvidia-smi.py`;
export const FIXTURE = loadGpuFixture();
export const [GPU0, GPU1] = FIXTURE.gpus;

/** [{key, prop}] for every `this.settings.bind("key", "prop", ...)` in the applet source. */
export function boundSettings(source) {
    return [...source.matchAll(/this\.settings\.bind\("([^"]+)",\s*"([^"]+)"/g)].map((m) => ({ key: m[1], prop: m[2] }));
}

/** Names of the panel widgets created by _buildUI() (`this._x = this._add_label(...)` etc.). */
export function panelWidgetNames(source) {
    return ["_box", ...[...source.matchAll(/this\.(_\w+) = this\._add_(?:label|pieChartArea)\(/g)].map((m) => m[1])];
}

/** A panel widget stub that records what the display code does to it. */
export function widget() {
    return {
        texts: [],
        visible: false,
        repaints: 0,
        set_text(text) { this.texts.push(text); },
        show() { this.visible = true; },
        hide() { this.visible = false; },
        queue_repaint() { this.repaints++; },
        get lastText() { return this.texts[this.texts.length - 1]; },
    };
}

/**
 * Builds an applet without running the Cinnamon constructor (it needs the panel, the settings
 * service and starts timers). Every piece of state the code relies on is set here, in three
 * groups:
 *
 *   1. Bound settings, at their settings-schema.json defaults (derived from the source's
 *      settings.bind() calls, so a new setting is covered automatically).
 *   2. Constructor state. Keep this in sync with the constructor: builder.test.js fails and names
 *      any field the constructor assigns that is missing here.
 *   3. State other init methods create (_decoder, panel widgets), plus test-only recorders.
 *
 * `overrides` is applied last and is the escape hatch for invalid input (any value, any field).
 * Cinnamon-only side effects are replaced by recorders:
 *   _show_err -> a.notifications, _on_settings_changed -> a.loopRestarts,
 *   on_orientation_changed -> a.layoutRebuilds, settings.setOptions/setValue -> a.setOptionsCalls /
 *   a.setValueCalls, global.logError/log -> a.errors / a.logs.
 */
export function appletWith(t, overrides = {}) {
    const loaded = loadApplet();
    const { NvidiaMonitorApplet, SMI_TIMEOUT_MS } = loaded.exports;
    const schema = loadSchema();
    const bound = boundSettings(loaded.source);
    const a = Object.create(NvidiaMonitorApplet.prototype);

    // 1. Bound settings
    for (const { key, prop } of bound) a[prop] = schema[key].default;

    // 2. Constructor state
    Object.assign(a, {
        _applet_path: GLib.path_get_dirname(FAKE_SMI),
        _panel_height: 30,
        _app_name: "NVIDIA Monitor",
        _uuid: "nvidia-monitor@kalin91",
        _instance_id: 1,
        orientation: 0,
        _turn_over: false,
        _monitorProc: null,
        _monitorStdin: null,
        _nvidiaSmiPath: FAKE_SMI,
        _smiProc: null,
        _smiCancellable: null,
        _smiTimeoutId: null,
        _smiTimeoutMs: SMI_TIMEOUT_MS,
        _smiFailing: false,
        _gpuDetectCancellable: null,
        _detectedGpuUuids: null,
        _history: [],
        _max_history_points: 43200,
        _updateLoopId: null,
        _last_output: "",
        _memUsedPercent: 0,
        _gpuUtilPercent: 0,
        _fanSpeedPercent: 0,
        _tempValue: 0,
        _sepText: " | ",
    });

    // 3. State from other init methods, and recorders
    a._decoder = new TextDecoder(a.encoding);           // _on_settings_changed()
    a._logFilePath = `${t.tmpDir}/samples.jsonl`;       // keeps the POC log out of /tmp
    a._pieChartSize = 24;                               // _buildUI()
    for (const name of panelWidgetNames(loaded.source)) a[name] = widget();

    Object.assign(a, {
        mod: loaded.exports,
        errors: loaded.errors,
        logs: loaded.logs,
        notifications: [],
        loopRestarts: 0,
        layoutRebuilds: 0,
        setOptionsCalls: [],
        setValueCalls: [],
        monitorLines: [],
    });
    const propOf = Object.fromEntries(bound.map(({ key, prop }) => [key, prop]));
    a.settings = {
        settingsData: Object.fromEntries(Object.entries(schema).filter(([, v]) => v && "default" in v).map(([k]) => [k, {}])),
        getDefaultValue: (key) => schema[key].default,
        setOptions: (key, options) => a.setOptionsCalls.push([key, options]),
        // Like Cinnamon: the bound property changes, but no bind callback fires
        setValue: (key, value) => {
            a.setValueCalls.push([key, value]);
            if (key in propOf) a[propOf[key]] = value;
        },
        finalize() {},
    };
    a._show_err = (msg) => a.notifications.push(msg);
    a._on_settings_changed = () => { a.loopRestarts++; };
    a.on_orientation_changed = () => { a.layoutRebuilds++; };

    return Object.assign(a, overrides);
}

/**
 * Pretends the monitor window is open: what _sendToMonitor() writes is parsed into
 * a.monitorLines, and closing it counts in a.monitorKills.
 */
export function withOpenMonitor(a) {
    a.monitorKills = 0;
    a._monitorProc = { force_exit: () => { a.monitorKills++; } };
    a._monitorStdin = {
        write_bytes: (bytes) => {
            for (const line of new TextDecoder("utf-8").decode(bytes.toArray()).split("\n").filter(Boolean)) {
                a.monitorLines.push(JSON.parse(line));
            }
        },
        flush() {},
    };
    return a;
}

/** The CSV line the fake prints for `gpu` in the per-tick query (SMI_QUERY_FIELDS order). */
export function dataLine(a, gpu) {
    return a.mod.SMI_QUERY_FIELDS.map((f) => gpu[f]).join(", ");
}

/**
 * The history point a correct applet records for `gpu`, computed from the fixture's raw fields
 * (not from the applet), so an implementation that ignores its input cannot match it.
 */
export function expectedPoint(gpu) {
    const num = (raw) => (raw.startsWith("[") ? null : Number(raw));
    return {
        ts: gpu.timestamp.replace(/ /g, "_"),
        gpu: num(gpu["utilization.gpu"]),
        mem: num(gpu["memory.used"]) / num(gpu["memory.total"]) * 100,
        temp: num(gpu["temperature.gpu"]),
        fan: num(gpu["fan.speed"]),
    };
}
