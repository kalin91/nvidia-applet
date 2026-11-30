// The "Graphics Card" setting: detection, the saved choice, switching and "Reset All Settings".
import { test } from "./lib/harness.js";
import { sleep, waitFor } from "./lib/async.js";
import { appletWith, boundSettings, expectedPoint, FIXTURE, GPU0, GPU1 } from "./lib/builders.js";
import { fakeSmi, smiCalls } from "./lib/fake-smi.js";
import { loadSchema } from "./lib/loader.js";

const FIRST_GPU = "First available GPU";
const asListed = (gpu) => ({ index: gpu.index, name: gpu.name, uuid: gpu.uuid });
const optionsFor = (gpus, extra = {}) => ({
    [FIRST_GPU]: "",
    ...Object.fromEntries(gpus.map((g) => [`${g.index}: ${g.name}`, g.uuid])),
    ...extra,
});
const idArgs = (argv) => argv.filter((arg) => arg.startsWith("--id"));
const queried = async (t, a) => {
    a._update();
    await waitFor(() => a._smiProc === null);
    return idArgs(smiCalls(t).at(-1) ?? []);
};

test("detection lists every GPU after 'First available GPU', keyed by UUID", async (t) => {
    const a = appletWith(t);
    a._detect_gpus();
    t.check(await waitFor(() => a.setOptionsCalls.length > 0), "detection never filled the setting");
    t.eq(smiCalls(t), [["--query-gpu=index,name,uuid", "--format=csv,noheader"]], "detection argv");
    t.eq(a.setOptionsCalls, [["gpu-uuid", optionsFor(FIXTURE.gpus)]], "options given to the setting");
    t.eq(a._detectedGpuUuids, FIXTURE.gpus.map((g) => g.uuid), "detected UUIDs");
});

test("a saved GPU that is detected is kept and nothing restarts", async (t) => {
    const a = appletWith(t, { gpu_uuid: GPU1.uuid, _history: [expectedPoint(GPU1)] });
    a._detect_gpus();
    await waitFor(() => a.setOptionsCalls.length > 0);
    t.eq(a.setValueCalls, [], "setValue calls");
    t.eq(a.gpu_uuid, GPU1.uuid, "saved GPU");
    t.eq([a.loopRestarts, a._history], [0, [expectedPoint(GPU1)]], "update loop restarts and history");
    t.eq(a.errors, [], "logged errors");
});

test("a saved GPU that is not detected is kept, listed as not detected, and the first GPU is monitored meanwhile", async (t) => {
    const a = appletWith(t, { gpu_uuid: "GPU-gone", _history: [expectedPoint(GPU1)] });
    a._detect_gpus();
    await waitFor(() => a.setOptionsCalls.length > 0);
    t.eq(a.setValueCalls, [], "the saved choice was overwritten");
    t.eq(a.gpu_uuid, "GPU-gone", "saved GPU");
    t.eq(a.setOptionsCalls, [["gpu-uuid", optionsFor(FIXTURE.gpus, { "Not detected: GPU-gone": "GPU-gone" })]], "options given to the setting");
    t.eq(a.errors, ["Nvidia Monitor: Selected GPU not found, using the first available GPU: GPU-gone"], "logged errors");
    t.eq([a._history, a.loopRestarts], [[], 1], "the switch to the first GPU (history cleared, loop restarted once)");
    t.eq(await queried(t, a), [], "--id args while the saved GPU is missing");
    t.eq(a._history, [expectedPoint(GPU0)], "history while the saved GPU is missing");
});

test("a missing GPU is monitored again once detected, without re-selecting it", async (t) => {
    const a = appletWith(t, { gpu_uuid: GPU1.uuid });
    a._on_gpus_detected([asListed(GPU0)]);
    t.eq(await queried(t, a), [], "--id args while GPU 1 is missing");
    a._on_gpus_detected([asListed(GPU0), asListed(GPU1)]);
    t.eq(await queried(t, a), [`--id=${GPU1.uuid}`], "--id args once GPU 1 is back");
    t.eq(a._history.at(-1), expectedPoint(GPU1), "last sample once GPU 1 is back");
    t.eq(a.setValueCalls, [], "setValue calls");
});

test("each GPU choice queries that GPU and records only its sample", async (t) => {
    for (const [saved, idArg, gpu, other] of [["", [], GPU0, GPU1], [GPU0.uuid, [`--id=${GPU0.uuid}`], GPU0, GPU1], [GPU1.uuid, [`--id=${GPU1.uuid}`], GPU1, GPU0]]) {
        const a = appletWith(t, { gpu_uuid: saved, _detectedGpuUuids: FIXTURE.gpus.map((g) => g.uuid) });
        t.eq(await queried(t, a), idArg, `--id args for saved=${JSON.stringify(saved)}`);
        t.eq(a._history, [expectedPoint(gpu)], `history for saved=${JSON.stringify(saved)}`);
        t.notEq(a._history[0], expectedPoint(other), `the other GPU's sample was recorded for saved=${JSON.stringify(saved)}`);
    }
});

test("switching GPU mid-query discards the previous GPU's sample", async (t) => {
    fakeSmi({ delay: 0.6 });
    const a = appletWith(t, { gpu_uuid: GPU0.uuid, _history: [expectedPoint(GPU0)] });
    a._update();
    a.gpu_uuid = GPU1.uuid;
    a._on_gpu_changed();
    await sleep(900);
    t.eq(a._history, [], "history after switching (the previous GPU's late sample leaked)");
    t.eq(a._last_output, "", "_last_output kept the previous GPU");
    t.eq(a.loopRestarts, 1, "update loop restarts");
    t.check(a._smiProc === null, "the previous GPU's query is still marked in flight");
});

test("Reset All Settings returns to the first GPU and discards the previous GPU's history and query", async (t) => {
    fakeSmi({ delay: 0.6 });
    const a = appletWith(t, { gpu_uuid: GPU1.uuid, temp_unit: "F", show_fan_speed: false, _history: [expectedPoint(GPU1)] });
    a._update();
    a._reset_all_settings();
    await sleep(900);
    const schema = loadSchema();
    for (const { key, prop } of boundSettings(a.mod.NvidiaMonitorApplet.toString())) {
        t.eq(a[prop], schema[key].default, `setting '${key}' after reset`);
    }
    t.eq(a._history, [], "history after reset (the previous GPU's samples were kept)");
    t.eq([a.loopRestarts, a.layoutRebuilds], [1, 1], "update loop restarts and layout rebuilds");
});

test("Reset All Settings keeps the history when the GPU does not change", (t) => {
    for (const monitorOpen of [false, true]) {
        const a = appletWith(t, { _history: [expectedPoint(GPU0)] });
        let monitorResets = 0;
        a._resetMonitor = () => { monitorResets++; };
        if (monitorOpen) a._monitorProc = { force_exit() {} };
        a._reset_all_settings();
        const name = `monitor ${monitorOpen ? "open" : "closed"}`;
        t.eq(a._history, [expectedPoint(GPU0)], `[${name}] history after reset`);
        t.eq([a.loopRestarts, a.layoutRebuilds, monitorResets], [0, 1, monitorOpen ? 1 : 0], `[${name}] loop restarts, layout rebuilds, monitor resets`);
    }
});

test("a failed detection is logged with its reason and leaves the setting untouched", async (t) => {
    fakeSmi({ fail: true, failStream: "stderr" });
    const a = appletWith(t, { gpu_uuid: GPU1.uuid });
    a._detect_gpus();
    t.check(await waitFor(() => a.errors.length > 0), "the detection failure was not reported");
    t.eq(a.errors, [`Nvidia Monitor: Could not detect NVIDIA GPUs: ${FIXTURE.driverError}\n`], "logged errors");
    t.eq([a.setOptionsCalls, a.setValueCalls, a.gpu_uuid], [[], [], GPU1.uuid], "setting after a failed detection");
    t.eq(a._detectedGpuUuids, null, "a failed detection must keep trusting the saved choice");
    t.eq(a.notifications, [], "a failed detection must not notify (the update loop reports nvidia-smi errors)");
});

test.skip("a failed detection logs the reason nvidia-smi prints on stdout",
    "CR #5 (open): the real nvidia-smi prints its errors on stdout with an empty stderr, and the applet only reads stderr",
    async (t) => {
        fakeSmi({ fail: true });
        const a = appletWith(t);
        a._detect_gpus();
        await waitFor(() => a.errors.length > 0);
        t.eq(a.errors, [`Nvidia Monitor: Could not detect NVIDIA GPUs: ${FIXTURE.driverError}\n`], "logged errors");
    });

test("a detection that cannot spawn nvidia-smi is logged and leaves the setting untouched", (t) => {
    const missing = `${t.tmpDir}/no-such-nvidia-smi`;
    const a = appletWith(t, { _nvidiaSmiPath: missing });
    a._detect_gpus();
    t.eq(a.errors, [`Nvidia Monitor: Could not detect NVIDIA GPUs: Failed to execute child process “${missing}” (No such file or directory)`], "logged errors");
    t.eq([a.setOptionsCalls, a.setValueCalls], [[], []], "setting calls");
});

test("removing the applet during detection leaves the setting untouched", async (t) => {
    fakeSmi({ delay: 0.5 });
    const a = appletWith(t);
    a._detect_gpus();
    a.on_applet_removed_from_panel();
    await sleep(800);
    t.eq([a.setOptionsCalls, a.errors], [[], []], "setting calls and errors after removal");
});
