# Copilot Instructions for nvidia-applet (Detailed Technical Spec)

This document provides deep technical details on the implementation strategies used in `applet.js` (Cinnamon JS/GJS) and `monitor.py` (Python GTK3).
**Note for guest developers:** This document is designed not only to guide the AI but to help you understand the *why* behind our architectural choices. Use this as a learning resource for understanding IPC, GIO, and Cinnamon applet design.

## 1. Applet Architecture & IPC (Inter-Process Communication)

The applet does not perform heavy graphing itself. It spawns a persistent Python subprocess (`monitor.py`) and feeds it real-time data via `stdin`.

**Why this architecture?**
Cinnamon applets run in the main Cinnamon process. Any heavy computation, blocking I/O, or complex plotting done directly in JS could block the Cinnamon main loop and make the UI unresponsive (the user's input would stop responding!). By offloading the visualization to a separate Python process, we ensure:
1.  **Isolation:** If the monitor crashes, Cinnamon stays alive.
2.  **Performance:** The heavy lifting of drawing graphed lines is done by Python/GTK, leaving the main Cinnamon process free for window management.

### 1.1 Spawning the Monitor Process
The applet uses `Gio.Subprocess` to launch the Python script. Arguments are passed to configure initial state (colors, axis units), but live data flows strictly over stdin.

**File:** `files/nvidia-monitor@kalin91/applet.js`
**Method:** `_openMonitor()`

**Technical Insight:**
We use `STDIN_PIPE` to establish a direct communication channel. This avoids the overhead of writing to temporary files on disk.

```javascript
// Arguments are constructed from current settings
let args = [
    "/usr/bin/python3",
    scriptPath,
    "--x", Math.round(x).toString(), // Absolute screen position
    "--color-gpu", this.gpu_color,   // Settings-defined colors
    // ... many other flags
];

// Spawn with STDIN_PIPE to allow streaming data
this._monitorProc = Gio.Subprocess.new(
    args,
    Gio.SubprocessFlags.STDIN_PIPE
);

this._monitorStdin = this._monitorProc.get_stdin_pipe();
```

### 1.2 Data Streaming Protocol
Data is gathered via `nvidia-smi`, parsed into a JSON object, and written to the pipe as a newline-delimited string. `GLib.Bytes` is used for safe buffer handling.

**Why GLib.Bytes?**
When working with GIO streams (`this._monitorStdin`), data must be passed as `GLib.Bytes` or raw byte arrays. `GLib.Bytes` provides an immutable wrapper around the data, which is efficient for passing memory between GLib functions. It helps avoid unnecessary copies and provides safe memory handling.

**Method:** `_sendToMonitor(data)`

```javascript
// data is an object: { ts, gpu, mem, temp, fan } — any metric may be null (see 1.3)
/* We use JSON because it is native to both JS and Python, making parsing trivial. */
let jsonStr = JSON.stringify(data) + "\n";
let bytes = GLib.Bytes.new(jsonStr);

// Writes to the Python process's standard input
/* flush() is critical to ensure the data is sent immediately and not buffered,
   minimizing latency on the graph. */
this._monitorStdin.write_bytes(bytes, null);
this._monitorStdin.flush(null);
```

### 1.3 Unavailable Metrics (`null`)
Not every GPU exposes every metric. Most laptops have no fan controlled by the NVIDIA driver, so `nvidia-smi` prints a bracketed placeholder instead of a number:

```
42, 6, 4096, 0, [N/A], 2026/11/30 13:36:57.558
```

**Why null and not 0?**
`0` is a valid reading (an idle GPU reports `0` utilization), so using it as a fallback would turn "unknown" into "valid data". Instead, `parseMetric()` returns `null` for any non-numeric field, and that `null` travels through the whole pipeline untouched.

**Rules:**
*   **Parsing (`applet.js`):** Always parse CSV fields with `parseMetric()`, never with a bare `parseFloat()` (`parseFloat("[N/A]")` is `NaN`, and `JSON.stringify(NaN)` silently becomes `null` anyway).
*   **Panel (`applet.js`):** Format values with `_formatMetric()`, which shows a translated "N/A". A pie chart cannot represent a missing value, so `_updateSection()` falls back to text for unavailable metrics.
*   **Monitor (`monitor.py` / `colored_graph.py`):** Label formatters receive `None` and must render "N/A". In the graph, `None` coordinates break the line, leaving a gap instead of a drop to the 0% line.

### 1.4 Polling nvidia-smi Without Blocking
The applet polls `nvidia-smi` on every tick of `_updateLoop()`. Because the applet lives inside the Cinnamon process (see the top of this section), the query must never block: a synchronous spawn freezes the whole desktop until `nvidia-smi` returns, and it can take seconds (e.g. while the driver wakes up after resume).

**Method:** `_update()` / `_on_smi_finished()`

```javascript
// Never GLib.spawn_command_line_sync(): it blocks the Cinnamon main loop
let proc = Gio.Subprocess.new(
    [this._nvidiaSmiPath, "--query-gpu=...", "--format=csv,noheader,nounits"],
    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
);
// The callback runs later, from the main loop, once nvidia-smi exits
proc.communicate_async(null, cancellable, (source, result) => this._on_smi_finished(source, result));
```

**Rules:**
*   **One query at a time:** if the previous query is still running when the next tick fires, `_update()` skips the tick, so a hung `nvidia-smi` never piles up processes.
*   **Time out hung queries:** each query arms a timer (`SMI_TIMEOUT_MS`). When it fires, `_on_smi_timeout()` reports the error and kills the process, but the query stays in flight until the process really exits. Otherwise a hung query would leave the panel showing stale values as if they were live, and a process the kill cannot stop (blocked in the driver) would let new ones pile up.
*   **Check the exit status:** a non-zero exit (e.g. "couldn't communicate with the NVIDIA driver") is reported as an error, never parsed as data. `_report_smi_error()` notifies only the first failure of a streak, since the loop retries every tick.
*   **Find the data line:** `nvidia-smi` may print other lines to stdout (e.g. `WARNING: infoROM is corrupted ...`). `findDataLine()` takes the first line with exactly one field per metric in `SMI_QUERY_FIELDS` (the same list that builds the query); output without one is reported as an error instead of keeping stale values.
*   **Cancel on removal:** `on_applet_removed_from_panel()` cancels the in-flight query and kills the process, so a late result never reaches the destroyed UI.
*   **Binary path:** `this._nvidiaSmiPath` is resolved once with `GLib.find_program_in_path()` in the constructor, the same lookup that checks `nvidia-smi` is installed.

## 2. Panel UI Custom drawing (Cairo/St)

The applet uses a hybrid approach for the panel UI: standard `St.Label` for text and `St.DrawingArea` for custom drawn elements (Pie charts, Vertical text).

**Why St and Cairo?**
*   **St (Shell Toolkit):** The standard library for Cinnamon UI widgets. Ideally, we use this for everything (buttons, layout).
*   **Cairo:** A 2D vector graphics library. We drop down to Cairo when we need to draw shapes (pies) or perform transformations (rotation) that standard St widgets don't support natively.

### 2.1 Vertical Orientation Handling
The applet explicitly supports `APPLET_ORIENT_LEFT` and `APPLET_ORIENT_RIGHT` by rotating text or reformatting strings.

**Strategy:**
1.  **Flag:** `this._turn_over` is set true for vertical panels.
2.  **Container:** `St.BoxLayout` switches `vertical: true` and alignment.
3.  **Text Rotation:** Uses `PangoCairo` to render text to a path, then rotates the context.

**Why PangoCairo?**
Drawing text purely with Cairo is difficult (you have to calculate font curves manually). **Pango** is a text layout engine that handles font selection, kerning, and Unicode. `PangoCairo` is the bridge that lets us draw Pango layouts onto a Cairo surface.

**Method:** `_draw_label`

```javascript
_draw_label = (actor, area) => {
    let cr = actor.get_context();
    let [w, h] = actor.get_surface_size();
    
    // Create layout
    let layout = PangoCairo.create_layout(cr);
    layout.set_text(area._custom_text || "", -1);

    // Rotate 90 degrees
    // We translate to center first to rotate around the center point, not the top-left corner.
    cr.translate(w / 2, h / 2);
    cr.rotate(Math.PI / 2); // 90 deg rotation

    // Center text visual
    cr.moveTo(-textWidth / 2, -textHeight / 2);
    PangoCairo.show_layout(cr, layout);
}
```

### 2.2 Pie Chart Rendering
Pie charts are drawn dynamically on `repaint` events using Cairo arcs.

**Method:** `_drawPie(area, percent, label)`

```javascript
// Background
cr.setSourceRGBA(0.2, 0.2, 0.2, 1.0);
cr.arc(centerX, centerY, radius, 0, 2 * Math.PI);
cr.fill();

// Data Slice (Green -> Red gradient logic)
if (percent > 0) {
    // Dynamic color calculation based on load
    if (percent < 0.5) { /* Green-ish */ } else { /* Red-ish */ }
    
    // Cairo uses a state-machine model. You set the source color, move the "pen",
    // describe the path (arc), and then fill it.
    cr.setSourceRGBA(r, g, b, 1.0);
    cr.moveTo(centerX, centerY);
    // Draw arc from -90deg (top) to load amount
    cr.arc(centerX, centerY, radius, -Math.PI / 2, -Math.PI / 2 + percent * 2 * Math.PI);
    cr.fill();
}
```

## 3. Monitor Backend (Python/GTK3)

The `monitor.py` script is a standalone GTK application that reads from stdin without blocking the UI.

### 3.1 Non-blocking Input Loop
It uses `GLib.io_add_watch` to listen for IO events on `sys.stdin`. This is critical for integrating file descriptor events with the GTK main loop.

**Critical Concept:**
Traditional python scripts use `input()` or `sys.stdin.read()`, but these block the program until data arrives. If we did that here, the window would freeze and not redraw or respond to clicks.
Instead, we use `GLib.io_add_watch` to tell the MAIN LOOP: "Call this function (`on_stdin_data`) only when there is data ready to read."

**File:** `files/nvidia-monitor@kalin91/scripts/monitor.py`
**Setup:**

```python
io_channel = GLib.IOChannel(sys.stdin.fileno())
# Watch for IN (data available) or HUP (pipe closed/parent died)
GLib.io_add_watch(io_channel, GLib.PRIORITY_DEFAULT, 
                  GLib.IOCondition.IN | GLib.IOCondition.HUP, 
                  self.on_stdin_data)
```

**Callback:** `on_stdin_data`

```python
def on_stdin_data(self, source, condition):
    if condition & GLib.IOCondition.HUP:
        Gtk.main_quit() # Exit if parent applet dies
        return False

    # Non-blocking read because we know data is waiting
    status, line, length, _ = source.read_line()
    if status == GLib.IOStatus.NORMAL and line:
        self.process_data(line) # Parse JSON and update state
    return True # Return True to keep the watch active
```

### 3.2 Graph Coordinate Calculation
The graph is redrawn on draw event (or data update). Coordinates are calculated mapping time/data-value to pixel space X/Y.

**Method:** `calculate_coords`

```python
def calculate_coords(self, width, height, graph_w, graph_h, margin_top, margin_right):
    coords = []
    # Calculate step per history point
    step_x = float(graph_w) / (self.max_history - 1)
    
    for i in range(points_to_draw):
        data = self.history[len(self.history) - 1 - i]
        
        # X: Right-aligned (Newest data at right edge)
        x = (width - margin_right) - (i * step_x)
        
        # Y: Inverted (0 at bottom, Height at top)
        # GTK coordinate system starts at (0,0) in top-left.
        # We need to invert the value so 100% load is at the top (low Y value).
        # val / max_val gives ratio (0.0 to 1.0)
        # (1 - ratio) flips it so 100% is at top (margin_top)
        def get_y(val, max_val=100.0):
             return margin_top + graph_h * (1 - (val / max_val))
        
        coords.append({ 'x': x, 'gpu': get_y(data['gpu']), ... })
    return coords
```

### 3.3 Dynamic Positioning
The window attempts to place itself adjacent to the panel, respecting screen boundaries.

**Method:** `setup_window_position`

```python
if orientation == 0: # TOP Panel
    target_x = x_applet + (w_applet / 2) - (win_w / 2) # Center horizontally on applet
    target_y = y_applet + h_applet + 5                 # Below panel
elif orientation == 1: # BOTTOM Panel
    target_y = y_applet - win_h - 5                    # Above panel

# Clamp to screen edges
target_x = max(0, min(target_x, screen_w - win_w))
target_y = max(0, min(target_y, screen_h - win_h))
self.window.move(int(target_x), int(target_y))
```

## 4. Settings Management

Settings are defined in `settings-schema.json` and bound in `applet.js`.

**Pattern:**
1.  **Schema:** JSON defines layout, widgets (combobox, spinbutton, colorchooser).
2.  **Binding:** Keys are bound to properties on the `applet` instance. Setting a bound property updates the variable automatically.
3.  **Reactivity:** A callback function triggers side effects (UI rebuild or Monitor reset).

**Why use settings.bind?**
It automates the tedious task of reading config files and updating variables. It also handles two-way binding: if the code changes the value, the settings UI updates, and if the user changes the UI, the variable updates.

```javascript
/* applet.js */
// AppletSettings is a wrapper provided by Cinnamon to simplify Gio.Settings usage
this.settings = new settings.AppletSettings(this, this._uuid, this._instance_id);

// Bind key "temp-color" to this.temp_color
// On change: call _resetMonitor() to restart python process with new args
this.settings.bind("temp-color", "temp_color", () => this._resetMonitor());

// Bind key "show-temp" to this.show_temp
// On change: call _on_update_display() to toggle label visibility immediately
this.settings.bind("show-temp", "show_temp", () => this._on_update_display());
```

### 4.1 Options Filled at Runtime (GPU Selection)
Some options cannot be known when the schema is written. The `gpu-uuid` combobox lists the installed GPUs, which only `nvidia-smi` knows, so the schema ships a single static option and the applet fills in the rest at startup.

**Methods:** `_detect_gpus()` / `_on_gpus_detected()` / `_on_gpu_changed()`

```javascript
// Schema default: { "First available GPU": "" }; "" means "whichever GPU nvidia-smi lists first"
let options = { [_("First available GPU")]: "" };
for (let gpu of gpus) options[`${gpu.index}: ${gpu.name}`] = gpu.uuid;
this.settings.setOptions("gpu-uuid", options);
```

**Why UUID and not index?**
The index is just the position in the `nvidia-smi` listing, so it shifts when a GPU is added, removed or reordered (e.g. an eGPU). The UUID identifies the card itself, so the saved choice keeps pointing at the same GPU.

**Rules:**
*   **Querying:** `_update()` adds the `--id` returned by `_selected_gpu_id()`. Without it `nvidia-smi` prints one line per GPU, so `_parse_and_display()` only reads the first data line (see 1.4).
*   **Switching:** `_on_gpu_changed()` cancels the in-flight query and clears the history, because a sample from the previous GPU must never mix into the new GPU's graph.
*   **Missing GPU:** if the saved UUID is not detected (e.g. an unplugged eGPU), the saved choice is **kept**: `_on_gpus_detected()` lists it as "Not detected: <uuid>" and `_selected_gpu_id()` queries the first GPU until it is detected again. Overwriting it would lose the user's choice for good.
*   **`setValue()` does not fire `bind` callbacks:** callbacks only run for changes made from the settings window, so code that calls `setValue()` must apply the change itself (as `_reset_all_settings()` does with `_on_gpu_changed()`).
*   **Schema upgrades:** when the schema changes, Cinnamon validates saved combobox values against the schema's *static* options, so an applet update resets the selection to "First available GPU".

## 5. Tests

Both halves of the applet have their own suite, and neither needs Cinnamon running.

```
tests/
├── js/        # applet.js, run with cjs (Cinnamon's GJS fork)
│   ├── run.js          # dependency-free runner: discovers *.test.js, one MainLoop per async test
│   ├── lib/            # loader, builders, async helpers, fake nvidia-smi wiring
│   └── fixtures/       # gpus.json (single source of fixture data) + fake-nvidia-smi.py
└── python/    # monitor.py and colored_graph.py, run with pytest
    ├── conftest.py     # sys.path, shared fixtures (real glade builder, MonitorNav factory)
    └── doubles.py      # recording Cairo context, fake widgets/screen, builders
tools/
└── vscode-cjs-tests/  # local VS Code extension: shows tests/js in the Test Explorer
```

**Running them**

```bash
npm install                           # once: ESLint
npm test                              # = cjs -m tests/js/run.js; append a name filter to run a subset
npm run lint                          # ESLint on applet.js, tests/js and the extension
npm run test:vscode-ext               # the VS Code extension's own tests (Node's test runner)

# Once: a venv that sees the system PyGObject/pycairo (pip cannot build them without the cairo headers)
uv venv --system-site-packages --python /usr/bin/python3 .venv
VIRTUAL_ENV=.venv uv pip install pytest pytest-cov
.venv/bin/python -m pytest            # add --cov for an informational coverage report
```

**Why not `poetry install`?** `poetry.lock` pins PyGObject and pycairo versions newer than the ones the distribution ships, and pip can only build those from source with the cairo/GObject headers installed. The venv above reuses the system packages instead, exactly like CI. Poetry (2.x) is still what regenerates `poetry.lock`.

CI (`.github/workflows/tests.yml`) runs ESLint, both suites, the extension's tests, ruff and mypy. The Python suite runs under `xvfb-run`, because `colored_graph` creates a `Gtk.Box` at import time.

**In VS Code**, the Python tests appear in the Test Explorer through the Python extension (pytest, interpreter `.venv/bin/python`). The JS suite needs `cjs`, so no Node-based adapter can run it; the local extension in `tools/vscode-cjs-tests` fills that gap (`npm run vscode-ext:install`, then reload the window; extensions are per VS Code profile, so use `VSCODE_PROFILE=<name> npm run vscode-ext:install` when the workspace opens in a non-default profile). It talks to `run.js` through a small protocol:
*   `--list --json` for discovery, and `--json [--id "<file> › <name>"]...` for runs. Every machine-readable line is `@@cjs-test ` + one JSON event (`list`, `info`, `start`, `pass`, `fail`, `skip`, `summary`, `crash`); any other line is test output.
*   `lib/cli.js` defines the protocol on the runner side, and `tools/vscode-cjs-tests/lib/protocol.js` on the extension side; a test fails if their prefixes drift.
*   Test ids must be unique per file: `run.js` refuses to run with duplicates, because `--id` and the Test Explorer could not tell them apart.

**Why the JS suite loads the real applet.js instead of a copy of its logic**
Cinnamon modules (`imports.ui`, `St`, `Clutter`) only exist inside the Cinnamon process. `tests/js/lib/loader.js` evaluates the real `applet.js` with **only those** stubbed, so GLib, Gio and the subprocess handling run for real against `fake-nvidia-smi.py`. Testing a re-implementation would prove nothing about the shipped file.

**Rules:**
*   **Derive, don't copy:** fixture data lives once (`fixtures/gpus.json`), the builder reads bound settings from the `settings.bind()` calls and their defaults from `settings-schema.json`, and parsing tests count fields from `SMI_QUERY_FIELDS`. A new setting or metric is covered without editing the tests.
*   **One builder per class:** `appletWith()` (JS) and the builders in `doubles.py` hold all the state the code relies on, including the escape hatch for invalid input. `builder.test.js` fails and names the field when the constructor assigns something the builder does not set (a missing `_smiTimeoutMs` once broke two ad-hoc harnesses silently).
*   **The fake behaves like the real binary:** errors go to **stdout** with an empty stderr, as real `nvidia-smi` does (`No devices were found`, exit 6).
*   **Known bugs are pinned, not hidden:** a test for an open bug is `test.skip(name, reason, ...)` (JS) or a strict `xfail` (Python), with the code-review finding in the reason. A strict `xfail` fails the run once the bug is fixed, as a reminder to remove the marker; a JS `test.skip` has to be removed by hand when the finding is fixed.
*   **Mutation-check new tests:** break the production code on a **copy** and confirm the test goes red. `APPLET_JS=<copy>` (JS) and `NVIDIA_MONITOR_SCRIPTS_DIR=<dir>` (Python) point the suites at the copy without editing anything.
