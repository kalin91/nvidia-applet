// Pure parsing helpers of applet.js: no subprocess, no main loop.
import { test } from "./lib/harness.js";
import { FIXTURE, GPU0, GPU1 } from "./lib/builders.js";
import { loadApplet } from "./lib/loader.js";

const { parseMetric, parseGpuList, findDataLine, SMI_QUERY_FIELDS } = loadApplet().exports;

test("parseMetric returns the number for numeric fields, including a falsy 0", (t) => {
    for (const [raw, expected] of [["42", 42], ["12.5", 12.5], ["4096", 4096], ["0", 0]]) {
        t.eq(parseMetric(raw), expected, `parseMetric(${JSON.stringify(raw)})`);
    }
    t.notEq(parseMetric("0"), null, `parseMetric("0") treated a real 0 reading as unavailable`);
});

test("parseMetric returns null for every unavailable placeholder, never 0 or NaN", (t) => {
    for (const raw of ["[N/A]", "[Not Supported]", "[Unknown Error]", "", "abc"]) {
        const value = parseMetric(raw);
        t.check(value === null, `parseMetric(${JSON.stringify(raw)}) is ${value}, expected null`);
    }
});

test("parseGpuList returns every GPU in order, keeping a comma inside a name", (t) => {
    const output = FIXTURE.gpus.map((g) => `${g.index}, ${g.name}, ${g.uuid}`).join("\n") + "\n";
    t.eq(parseGpuList(output),
        FIXTURE.gpus.map((g) => ({ index: g.index, name: g.name, uuid: g.uuid })),
        "GPU list parsed from the fixture");
    t.check(parseGpuList(output)[1].name === GPU1.name, `comma name truncated: ${parseGpuList(output)[1].name}`);
});

test("parseGpuList skips blank and malformed lines", (t) => {
    const output = `\n${GPU0.index}, ${GPU0.name}, ${GPU0.uuid}\ngarbage\n0, only-two\n\n`;
    t.eq(parseGpuList(output), [{ index: GPU0.index, name: GPU0.name, uuid: GPU0.uuid }], "GPU list with junk lines");
    t.eq(parseGpuList(""), [], "GPU list of empty output");
});

function line(fieldCount, start = 10) {
    return Array.from({ length: fieldCount }, (_v, i) => `${start + i}`).join(", ");
}

test("findDataLine skips a warning line before the data", (t) => {
    const n = SMI_QUERY_FIELDS.length;
    t.eq(findDataLine(`${FIXTURE.warningLine}\n${line(n)}\n`), line(n).split(", "), "fields after an infoROM warning");
    t.eq(findDataLine(`WARNING: a, b\n${line(n)}`), line(n).split(", "), "fields after a warning that contains commas");
});

test("findDataLine only accepts exactly one field per queried metric", (t) => {
    const n = SMI_QUERY_FIELDS.length;
    t.eq(findDataLine(`${line(n + 1, 50)}\n${line(n)}`), line(n).split(", "), "a line with one field too many was accepted");
    t.eq(findDataLine(line(n - 1)), null, "a line with one field too few was accepted");
    t.eq(findDataLine(""), null, "empty output");
});

test("findDataLine returns the first of several data lines, trimmed", (t) => {
    const n = SMI_QUERY_FIELDS.length;
    t.eq(findDataLine(`  ${line(n, 10)}  \n${line(n, 90)}\n`), line(n, 10).split(", "), "first data line");
});

test("the per-tick query fields match the columns the fixture provides", (t) => {
    for (const field of SMI_QUERY_FIELDS) {
        t.check(field in GPU0 && field in GPU1, `queried field '${field}' is missing from tests/js/fixtures/gpus.json`);
    }
});
