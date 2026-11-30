// Main-loop helpers: the applet hands nvidia-smi results back through GLib callbacks, so tests
// must yield to the loop instead of blocking.
import GLib from "gi://GLib";

export function sleep(ms) {
    return new Promise((resolve) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

/**
 * Polls `condition` every 20 ms until it is true or `timeoutMs` passes. Returns whether it became
 * true, so the caller asserts on it with its own message instead of relying on a fixed sleep.
 */
export async function waitFor(condition, timeoutMs = 3000) {
    const deadline = GLib.get_monotonic_time() + timeoutMs * 1000;
    while (GLib.get_monotonic_time() < deadline) {
        if (condition()) return true;
        await sleep(20);
    }
    return condition();
}

/**
 * Runs `fn` while a 25 ms heartbeat measures the longest main-loop stall, in ms. A blocking call
 * inside `fn` shows up as a gap as long as the call itself.
 */
export async function maxMainLoopStall(fn) {
    let last = GLib.get_monotonic_time();
    let maxGap = 0;
    const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 25, () => {
        const now = GLib.get_monotonic_time();
        maxGap = Math.max(maxGap, (now - last) / 1000);
        last = now;
        return GLib.SOURCE_CONTINUE;
    });
    try {
        await fn();
    } finally {
        GLib.source_remove(id);
    }
    return maxGap;
}
