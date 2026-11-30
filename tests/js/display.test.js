// _parse_and_display(): the point recorded for each sample and what the panel shows.
import { test } from "./lib/harness.js";
import { appletWith, dataLine, expectedPoint, FIXTURE, GPU0, GPU1, withOpenMonitor } from "./lib/builders.js";

const TEXT_MODES = { memory_display_mode: "text", gpu_display_mode: "text", fan_display_mode: "text" };
const isUnavailable = (raw) => raw.startsWith("[");

/** A GPU fixture with some raw fields replaced (e.g. a metric reported as unavailable). */
const gpuWith = (gpu, fields) => ({ ...gpu, ...fields });

test("records the sample of each GPU without crossing fields, with an unavailable fan as null", (t) => {
    for (const gpu of FIXTURE.gpus) {
        const a = appletWith(t);
        a._parse_and_display(`${dataLine(a, gpu)}\n`);
        t.eq(a._history, [expectedPoint(gpu)], `history for GPU ${gpu.index}`);
    }
    const a = appletWith(t);
    a._parse_and_display(dataLine(a, GPU0));
    t.notEq(a._history[0].fan, 0, `GPU 0's [N/A] fan was recorded as 0`);
});

test("sends exactly the recorded point to an open monitor window", (t) => {
    const a = withOpenMonitor(appletWith(t));
    a._parse_and_display(dataLine(a, GPU1));
    t.eq(a.monitorLines, [expectedPoint(GPU1)], "lines written to the monitor's stdin");
    t.eq(a.monitorLines, a._history, "monitor and history disagree");
});

test("an unavailable or zero-sized memory is recorded as null, never as 0%", (t) => {
    for (const [name, fields] of [["used [N/A]", { "memory.used": "[N/A]" }], ["total 0", { "memory.total": "0" }], ["total [N/A]", { "memory.total": "[N/A]" }]]) {
        const a = appletWith(t);
        a._parse_and_display(dataLine(a, gpuWith(GPU1, fields)));
        t.check(a._history[0]?.mem === null, `memory ${name}: recorded mem is ${a._history[0]?.mem}, expected null`);
    }
});

test("text mode shows every metric of the GPU in the output", (t) => {
    for (const gpu of FIXTURE.gpus) {
        const a = appletWith(t, TEXT_MODES);
        a._parse_and_display(dataLine(a, gpu));
        const fan = gpu["fan.speed"];
        t.eq(a._label.lastText, `${gpu["temperature.gpu"]}°C`, `temperature label for GPU ${gpu.index}`);
        t.eq(a._memLabel.lastText, `${gpu["memory.used"]}MiB / ${gpu["memory.total"]}MiB`, `memory label for GPU ${gpu.index}`);
        t.eq(a._gpuLabel.lastText, `GPU: ${gpu["utilization.gpu"]}%`, `utilization label for GPU ${gpu.index}`);
        t.eq(a._fanLabel.lastText, isUnavailable(fan) ? "Fan: N/A" : `Fan: ${fan}%`, `fan label for GPU ${gpu.index}`);
    }
});

test("a 0% utilization is shown as 0%, not as N/A", (t) => {
    const a = appletWith(t, TEXT_MODES);
    a._parse_and_display(dataLine(a, gpuWith(GPU1, { "utilization.gpu": "0" })));
    t.eq(a._gpuLabel.lastText, "GPU: 0%", "utilization label for a 0 reading");
});

test("temperature is converted to Fahrenheit when the unit is F", (t) => {
    for (const gpu of FIXTURE.gpus) {
        const a = appletWith(t, { temp_unit: "F" });
        a._parse_and_display(dataLine(a, gpu));
        const fahrenheit = (Number(gpu["temperature.gpu"]) * 9 / 5 + 32).toFixed(1);
        t.eq(a._label.lastText, `${fahrenheit}°F`, `temperature label for GPU ${gpu.index}`);
        t.eq(a._history[0].temp, Number(gpu["temperature.gpu"]), `history must keep Celsius for GPU ${gpu.index}`);
    }
});

test("an unavailable temperature shows N/A without a unit, and the vertical layout keeps the unit header", (t) => {
    const gpu = gpuWith(GPU1, { "temperature.gpu": "[N/A]" });
    const horizontal = appletWith(t);
    horizontal._parse_and_display(dataLine(horizontal, gpu));
    t.eq(horizontal._label.lastText, "N/A", "horizontal temperature label");
    t.check(horizontal._history[0].temp === null, `recorded temp is ${horizontal._history[0].temp}, expected null`);
    const vertical = appletWith(t, { _turn_over: true });
    vertical._parse_and_display(dataLine(vertical, gpu));
    t.eq(vertical._label.lastText, "↓°C\nN/A", "vertical temperature label");
});

test("the vertical layout shows compact labels, with N/A for the unavailable fan", (t) => {
    const a = appletWith(t, { ...TEXT_MODES, _turn_over: true });
    a._parse_and_display(dataLine(a, GPU0));
    const memPct = Math.floor(Number(GPU0["memory.used"]) / Number(GPU0["memory.total"]) * 100);
    t.eq(a._memLabel.lastText, `MEM:${memPct}%`, "vertical memory label");
    t.eq(a._gpuLabel.lastText, `GPU:${GPU0["utilization.gpu"]}%`, "vertical utilization label");
    t.eq(a._fanLabel.lastText, "FAN:N/A", "vertical fan label");
});

test("a metric in pie mode falls back to text only while it is unavailable", (t) => {
    // Every *_display_mode defaults to "pie"
    const a = appletWith(t);
    a._parse_and_display(dataLine(a, GPU0));
    t.check(!a._fanPieChartArea.visible && a._fanLabel.visible, `GPU 0 fan [N/A]: pie visible=${a._fanPieChartArea.visible}, label visible=${a._fanLabel.visible}; expected the text label`);
    t.eq(a._fanLabel.lastText, "Fan: N/A", "fan text shown instead of the pie");
    t.check(a._gpuPieChartArea.visible && !a._gpuLabel.visible, "GPU 0 utilization 0% is available but its pie was replaced by text");

    const b = appletWith(t);
    b._parse_and_display(dataLine(b, GPU1));
    t.check(b._fanPieChartArea.visible && !b._fanLabel.visible, `GPU 1 fan 55%: pie visible=${b._fanPieChartArea.visible}, label visible=${b._fanLabel.visible}; expected the pie`);
});

test("separators are shown exactly between visible metrics, for every combination", (t) => {
    for (let mask = 0; mask < 16; mask++) {
        const [temp, mem, gpu, fan] = [1, 2, 4, 8].map((bit) => Boolean(mask & bit));
        const a = appletWith(t, { show_temp: temp, show_memory: mem, show_gpu_util: gpu, show_fan_speed: fan });
        a._parse_and_display(dataLine(a, GPU1));
        const name = `temp=${temp} mem=${mem} gpu=${gpu} fan=${fan}`;
        t.eq(a._sep1.visible, temp && (mem || gpu || fan), `[${name}] separator after temperature`);
        t.eq(a._sep2.visible, mem && (gpu || fan), `[${name}] separator after memory`);
        t.eq(a._sep3.visible, gpu && fan, `[${name}] separator after utilization`);
        if (!mask) t.eq([a._label.lastText, a._label.visible], ["Nvidia", true], "placeholder when every metric is hidden");
    }
});

test("_formatMetric shows N/A only for null, and formats a falsy 0", (t) => {
    const a = appletWith(t);
    t.eq(a._formatMetric(null, (v) => `${v}%`), "N/A", "_formatMetric(null)");
    t.eq(a._formatMetric(0, (v) => `${v}%`), "0%", "_formatMetric(0)");
});

test("output without a data line leaves the history and the panel untouched", (t) => {
    const a = appletWith(t);
    a._parse_and_display(`${FIXTURE.warningLine}\n`);
    t.eq(a._history, [], "history after a warning-only output");
    t.eq(a._label.texts, [], "panel label after a warning-only output");
});
