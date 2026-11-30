// The per-tick nvidia-smi query (_update / _on_smi_finished / _on_smi_timeout): it must never
// block Cinnamon, never overlap, and report every way nvidia-smi can fail.
import { test } from "./lib/harness.js";
import { maxMainLoopStall, sleep, waitFor } from "./lib/async.js";
import { appletWith, dataLine, expectedPoint, FAKE_SMI, FIXTURE, GPU0, GPU1 } from "./lib/builders.js";
import { fakeSmi, smiCalls } from "./lib/fake-smi.js";

const done = (a) => a._smiProc === null;
const timeoutMessage = (a) => `nvidia-smi did not respond in time (${a._smiTimeoutMs / 1000} s)`;

test("a slow nvidia-smi never stalls the main loop, and its output is parsed once", async (t) => {
    fakeSmi({ delay: 1 });
    const a = appletWith(t);
    const stall = await maxMainLoopStall(async () => {
        a._update();
        a._update(); // next tick while the first query is still running
        t.check(await waitFor(() => done(a) && a._history.length > 0, 4000), "the query never finished");
    });
    t.check(stall < 300, `main loop stalled for ${Math.round(stall)} ms while nvidia-smi ran (must stay < 300 ms)`);
    t.eq(a._history, [expectedPoint(GPU0)], "history after one slow query (first GPU, no --id)");
    t.eq(a._last_output, `${dataLine(a, GPU0)}\n${dataLine(a, GPU1)}\n`, "_last_output must be nvidia-smi's exact stdout");
    t.eq(smiCalls(t).length, 1, "nvidia-smi spawns for two overlapping ticks");
});

test("queries the metrics in SMI_QUERY_FIELDS order, adding --id only for a selected GPU", async (t) => {
    const base = (a) => [`--query-gpu=${a.mod.SMI_QUERY_FIELDS.join(",")}`, "--format=csv,noheader,nounits"];
    const first = appletWith(t);
    first._update();
    await waitFor(() => done(first));
    const selected = appletWith(t, { gpu_uuid: GPU1.uuid });
    selected._update();
    await waitFor(() => done(selected));
    t.eq(smiCalls(t), [base(first), [...base(selected), `--id=${GPU1.uuid}`]], "argv of each nvidia-smi call");
    t.eq(selected._history, [expectedPoint(GPU1)], "history of the selected GPU");
});

test("a non-zero exit is reported with nvidia-smi's stderr and never parsed", async (t) => {
    fakeSmi({ fail: true, failStream: "stderr" });
    const a = appletWith(t, { _last_output: "previous", _history: [expectedPoint(GPU1)] });
    a._update();
    t.check(await waitFor(() => done(a)), "the failed query is still marked in flight");
    const reason = `${FIXTURE.driverError}\n`;
    t.eq(a._label.texts, ["Error"], "panel label");
    t.eq(a.errors, [`Nvidia Monitor: Failed to run nvidia-smi. Stderr: ${reason}`], "logged errors");
    t.eq(a.notifications, [`Failed to run nvidia-smi.\n${reason}`], "notifications");
    t.eq(a._history, [expectedPoint(GPU1)], "history must not change on failure");
    t.eq(a._last_output, "previous", "_last_output must not change on failure");
});

test.skip("a non-zero exit reports the reason nvidia-smi prints on stdout",
    "CR #5 (open): the real nvidia-smi prints its errors on stdout with an empty stderr, and the applet only reads stderr",
    async (t) => {
        fakeSmi({ fail: true }); // stdout, like the real nvidia-smi
        const a = appletWith(t);
        a._update();
        await waitFor(() => done(a));
        t.eq(a.notifications, [`Failed to run nvidia-smi.\n${FIXTURE.driverError}\n`], "notifications");
    });

test("a failure streak notifies once, and a success ends the streak", async (t) => {
    const a = appletWith(t);
    const tick = async () => { a._update(); await waitFor(() => done(a)); };
    fakeSmi({ fail: true, failStream: "stderr" });
    await tick();
    await tick();
    t.eq(a.notifications.length, 1, "notifications after two consecutive failures");
    t.eq(a._label.texts, ["Error", "Error"], "every failure must still update the label");
    fakeSmi({});
    await tick();
    t.check(a._smiFailing === false, "a successful query did not end the failure streak");
    fakeSmi({ fail: true, failStream: "stderr" });
    await tick();
    t.eq(a.notifications.length, 2, "notifications after fail, fail, success, fail");
});

test("a spawn failure is reported as an unexpected error and later queries still run", async (t) => {
    const missing = `${t.tmpDir}/no-such-nvidia-smi`;
    const a = appletWith(t, { _nvidiaSmiPath: missing });
    a._update();
    const spawnError = `Failed to execute child process “${missing}” (No such file or directory)`;
    t.eq(a._label.texts, ["Err"], "panel label");
    t.eq(a.notifications, [`Nvidia Monitor: An unexpected error occurred while running nvidia-smi.\n ${spawnError}`], "notifications");
    t.eq(a.errors, [`GLib.SpawnError: ${spawnError}`], "logged errors");
    t.check(done(a), "a failed spawn left a query marked in flight, so every later tick would be skipped");
    a._nvidiaSmiPath = FAKE_SMI;
    a._update();
    t.check(await waitFor(() => a._history.length === 1), "no query ran after the spawn failure");
    t.eq(a._history, [expectedPoint(GPU0)], "history once nvidia-smi is back");
});

test("output without a data line is reported and the previous state is kept", async (t) => {
    fakeSmi({ prefix: FIXTURE.warningLine, noData: true });
    const a = appletWith(t, { _last_output: "previous", _history: [expectedPoint(GPU1)] });
    a._update();
    await waitFor(() => done(a));
    const output = `${FIXTURE.warningLine}\n`;
    t.eq(a._label.texts, ["Error"], "panel label");
    t.eq(a.notifications, [`Unexpected nvidia-smi output:\n${output}`], "notifications");
    t.eq(a.errors, [`Nvidia Monitor: Unexpected nvidia-smi output: ${output}`], "logged errors");
    t.eq(a._history, [expectedPoint(GPU1)], "history must not change");
    t.eq(a._last_output, "previous", "_last_output must not change");
});

test("a warning line before the data does not hide the sample", async (t) => {
    fakeSmi({ prefix: FIXTURE.warningLine });
    const a = appletWith(t);
    a._update();
    await waitFor(() => done(a));
    t.eq(a._history, [expectedPoint(GPU0)], "history after output with a leading warning");
    t.eq(a.notifications, [], "notifications");
});

test("removing the applet mid-query kills nvidia-smi and discards its late result", async (t) => {
    fakeSmi({ delay: 2 });
    const a = appletWith(t);
    a._update();
    const proc = a._smiProc;
    a.on_applet_removed_from_panel();
    t.check(await waitFor(() => proc.get_identifier() === null, 3000), "nvidia-smi was not killed on removal");
    await sleep(300);
    t.eq(a._history, [], "history after removal");
    t.eq([a._label.texts, a.notifications, a.errors], [[], [], []], "UI touched after removal (labels, notifications, errors)");
    t.check(a._smiTimeoutId === null, "the timeout timer is still armed after removal");
});

test("a hung query is reported after the timeout, killed, and the next tick recovers", async (t) => {
    fakeSmi({ delay: 30 });
    const a = appletWith(t, { _smiTimeoutMs: 200 });
    a._update();
    const proc = a._smiProc;
    t.check(await waitFor(() => done(a), 3000), "the hung query is still marked in flight, so every later tick would be skipped");
    t.check(proc.get_identifier() === null, "the hung nvidia-smi was not killed");
    t.eq(a.notifications, [timeoutMessage(a)], "notifications");
    t.eq(a.errors[0], `Nvidia Monitor: ${timeoutMessage(a)}`, "first logged error");
    t.check(a._label.texts.length > 0 && a._label.texts.every((l) => l === "Error"), `labels ${JSON.stringify(a._label.texts)}, expected only "Error"`);
    t.eq(a._history, [], "a hung query recorded a sample");
    fakeSmi({});
    a._update();
    t.check(await waitFor(() => a._history.length === 1), "no recovery after the hang");
    t.eq(a._history, [expectedPoint(GPU0)], "history after recovery");
    t.check(a._smiFailing === false, "the error streak was not cleared after recovering");
});

test("a query faster than the timeout is never reported as hung and disarms its timer", async (t) => {
    fakeSmi({ delay: 0.1 });
    const a = appletWith(t, { _smiTimeoutMs: 600 });
    a._update();
    await waitFor(() => done(a));
    await sleep(700);
    t.eq(a.notifications, [], "notifications");
    t.check(a._smiTimeoutId === null, "the timeout timer is still armed after the query finished");
});

test("a process the kill cannot stop is reported once, blocks new spawns, and its late result is used", async (t) => {
    fakeSmi({ delay: 1.2 });
    const a = appletWith(t, { _smiTimeoutMs: 200 });
    a._update();
    a._smiProc.force_exit = () => {}; // like a process blocked in the driver
    t.check(await waitFor(() => smiCalls(t).length === 1), "the first query never started");
    await sleep(400);
    a._update();
    await sleep(150);
    a._update();
    t.eq(smiCalls(t).length, 1, "nvidia-smi spawns while one was stuck");
    t.eq(a.notifications, [timeoutMessage(a)], "notifications while stuck");
    t.check(await waitFor(() => a._history.length === 1, 3000), "the stuck query's late result was lost");
    t.eq(a._history, [expectedPoint(GPU0)], "history after the stuck query finished");
    t.check(a._smiFailing === false, "the error streak was not cleared after the late success");
});

test("a cancelled query's late callback does not disarm the next query's timer", async (t) => {
    fakeSmi({ delay: 0.6 });
    const a = appletWith(t, { _smiTimeoutMs: 5000 });
    a._update();
    a._cancel_smi_query();
    a._update();
    await sleep(150); // the cancelled query's callback runs here
    t.check(a._smiProc !== null, "the new query is no longer marked in flight");
    t.check(a._smiTimeoutId !== null, "the cancelled query's callback disarmed the new query's timer");
    t.check(await waitFor(() => done(a), 3000), "the new query never finished");
    t.eq(a._history, [expectedPoint(GPU0)], "only the new query may record a sample");
});
