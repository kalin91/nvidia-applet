// Guards the builder itself: tests build applets without the Cinnamon constructor, so a field the
// constructor starts assigning must also be set by appletWith(), or every test silently runs
// with it undefined (this is how two ad-hoc harnesses broke when _smiTimeoutMs was added).
import { test } from "./lib/harness.js";
import { appletWith, boundSettings, panelWidgetNames } from "./lib/builders.js";
import { loadApplet, loadSchema } from "./lib/loader.js";

function constructorFields(source) {
    const body = source.match(/\n {4}constructor\([^)]*\)\s*\{([\s\S]*?)\n {4}\}\n/);
    if (!body) throw new Error("could not find the NvidiaMonitorApplet constructor in applet.js");
    return [...new Set([...body[1].matchAll(/this\.(\w+)\s*=(?!=)/g)].map((m) => m[1]))];
}

test("the builder sets every field the constructor assigns", (t) => {
    const { source } = loadApplet();
    const fields = constructorFields(source);
    t.check(fields.length > 0, "no constructor fields found; the parser no longer matches applet.js");
    const a = appletWith(t);
    for (const field of fields) {
        t.check(Object.prototype.hasOwnProperty.call(a, field),
            `constructor field '${field}' is not set by appletWith(); add it to tests/js/lib/builders.js`);
    }
});

test("the builder sets every bound setting to its schema default", (t) => {
    const { source } = loadApplet();
    const schema = loadSchema();
    const bound = boundSettings(source);
    t.check(bound.length > 0, "no settings.bind() calls found; the parser no longer matches applet.js");
    const a = appletWith(t);
    for (const { key, prop } of bound) {
        t.check(key in schema, `bound setting '${key}' does not exist in settings-schema.json`);
        t.eq(a[prop], schema[key]?.default, `bound property '${prop}' (setting '${key}') is not at its schema default`);
    }
});

test("the builder creates every panel widget _buildUI() creates", (t) => {
    const { source } = loadApplet();
    const names = panelWidgetNames(source);
    t.check(names.length > 1, "no panel widgets found; the parser no longer matches applet.js");
    const a = appletWith(t);
    for (const name of names) {
        t.check(typeof a[name]?.set_text === "function", `panel widget '${name}' is not stubbed by appletWith()`);
    }
});

test("builder overrides win over every default, including invalid values", (t) => {
    const a = appletWith(t, { gpu_uuid: undefined, _smiTimeoutMs: -1, _history: null });
    t.check(a.gpu_uuid === undefined, `gpu_uuid override ignored: ${a.gpu_uuid}`);
    t.check(a._smiTimeoutMs === -1, `_smiTimeoutMs override ignored: ${a._smiTimeoutMs}`);
    t.check(a._history === null, `_history override ignored: ${a._history}`);
});
