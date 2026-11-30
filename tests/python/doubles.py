"""Test doubles and builders shared by the Python test suite.

Real GTK widgets are used wherever their state can be read back (labels, check buttons, boxes). Doubles
only replace what cannot be observed or must not run in a test:

- ``RecordingContext``: a Cairo context does not expose the path it drew, so every call is recorded.
- ``RecordingWindow`` / ``RecordingCanvas``: the monitor only *moves*, *presents* or *feeds* them, and a
  real window would pop up on the developer's screen.
- ``FakeDisplay``: the screen size must be fixed for window-placement maths to be checkable.
- ``FakeIOSource``: stdin read results (EOF, short tuples, read errors) that a real pipe cannot produce
  on demand.
- ``BuilderWithout``: the real glade builder minus some objects, to express a broken UI file — the
  malformed input the type system cannot (R9.3).
"""

import xml.etree.ElementTree as ET
from dataclasses import dataclass
from typing import Any, Callable, Iterable, Optional, Sequence, cast

from cairo import Context as CairoContext
from gi import require_version

require_version("Gtk", "3.0")
from gi.repository import Gtk  # type: ignore  # noqa: E402

import colored_graph as cg  # noqa: E402
import monitor as monitor_module  # noqa: E402

Formatter = Callable[[Optional[float], int], str]


# --- Cairo ---------------------------------------------------------------------------------------


@dataclass
class TextExtents:
    """The two fields of ``cairo.TextExtents`` the production code reads."""

    width: float
    height: float


class RecordingContext:
    """Stand-in for ``cairo.Context`` that records every call, in order, as ``(name, *args)``.

    ``text_extents`` is the only call whose result is used, so it answers a deterministic size
    (6 px per character, 10 px high) instead of measuring a font.
    """

    CHAR_WIDTH = 6.0
    TEXT_HEIGHT = 10.0

    def __init__(self) -> None:
        """Start with no recorded calls."""
        self.ops: list[tuple[Any, ...]] = []

    def __getattr__(self, name: str) -> Callable[..., None]:
        """Record any drawing call that has no explicit implementation.

        Parameters:
            name: The Cairo method name.

        Raises:
            None

        Returns:
            Callable[..., None]: A recorder that appends ``(name, *args)`` to ``ops``.
        """

        def record(*args: Any) -> None:
            """Append the call to the log."""
            self.ops.append((name, *args))

        return record

    def text_extents(self, text: str) -> TextExtents:
        """Record the call and answer a fixed-metrics size for ``text``.

        Parameters:
            text: The text being measured.

        Raises:
            None

        Returns:
            TextExtents: ``len(text) * CHAR_WIDTH`` wide and ``TEXT_HEIGHT`` high.
        """
        self.ops.append(("text_extents", text))
        return TextExtents(len(text) * self.CHAR_WIDTH, self.TEXT_HEIGHT)

    def named(self, *names: str) -> list[tuple[Any, ...]]:
        """Return the recorded calls whose name is one of ``names``, in order.

        Parameters:
            names: The Cairo method names to keep.

        Raises:
            None

        Returns:
            list[tuple[Any, ...]]: The matching calls.
        """
        return [op for op in self.ops if op[0] in names]

    def segments(self) -> list[tuple[tuple[float, float], tuple[float, float]]]:
        """Return every straight segment drawn as a ``move_to`` immediately followed by a ``line_to``.

        Raises:
            None

        Returns:
            list: ``((x1, y1), (x2, y2))`` pairs, in drawing order.
        """
        path = self.named("move_to", "line_to")
        return [
            ((first[1], first[2]), (second[1], second[2]))
            for first, second in zip(path, path[1:])
            if first[0] == "move_to" and second[0] == "line_to"
        ]

    def shown_texts(self) -> list[str]:
        """Return the text of every ``show_text`` call, in order.

        Raises:
            None

        Returns:
            list[str]: The drawn strings.
        """
        return [op[1] for op in self.named("show_text")]

    def as_cairo(self) -> CairoContext:
        """Return this recorder typed as the Cairo context the production code expects.

        Raises:
            None

        Returns:
            CairoContext: ``self``, cast for the type checker only.
        """
        return cast(CairoContext, self)


# --- GTK -----------------------------------------------------------------------------------------


class RecordingGraphArea(Gtk.DrawingArea):
    """A real drawing area (so signals can be connected) that counts ``queue_draw`` calls."""

    def __init__(self) -> None:
        """Start with no redraw requested."""
        super().__init__()
        self.redraws = 0

    def queue_draw(self) -> None:
        """Count the redraw request instead of scheduling one."""
        self.redraws += 1


class LabelBuilder:
    """Minimal ``Gtk.Builder`` stand-in that serves a fresh ``Gtk.Label`` for every ``label_<name>``.

    ``missing`` names objects the builder does not have, which is how a broken glade file looks to
    ``DataSeries``.
    """

    def __init__(self, missing: Iterable[str] = ()) -> None:
        """Create the builder.

        Parameters:
            missing: Object ids ``get_object`` must answer ``None`` for.
        """
        self.missing = set(missing)
        self.labels: dict[str, Gtk.Label] = {}

    def get_object(self, object_id: str) -> Optional[Gtk.Label]:
        """Return the label for ``object_id``, or ``None`` when it is listed as missing.

        Parameters:
            object_id: The glade object id.

        Raises:
            None

        Returns:
            Optional[Gtk.Label]: The (cached) label.
        """
        if object_id in self.missing:
            return None
        return self.labels.setdefault(object_id, Gtk.Label())


class BuilderWithout:
    """The real glade builder, except that the objects in ``missing`` are not found."""

    def __init__(self, builder: Gtk.Builder, missing: Iterable[str]) -> None:
        """Wrap ``builder``.

        Parameters:
            builder: A builder loaded from the real glade file.
            missing: Object ids to hide.
        """
        self.builder = builder
        self.missing = set(missing)

    def get_object(self, object_id: str) -> Any:
        """Return the real object, or ``None`` when it is hidden.

        Parameters:
            object_id: The glade object id.

        Raises:
            None

        Returns:
            Any: The GTK object or ``None``.
        """
        return None if object_id in self.missing else self.builder.get_object(object_id)

    def connect_signals(self, handler: Any) -> None:
        """Delegate signal wiring to the real builder.

        Parameters:
            handler: The object holding the signal handlers.
        """
        self.builder.connect_signals(handler)


class RecordingWindow:
    """Records the calls the monitor makes on its window: ``move``, ``present`` and ``show_all``."""

    def __init__(self) -> None:
        """Start with no recorded calls."""
        self.moves: list[tuple[int, int]] = []
        self.presents = 0

    def move(self, x: int, y: int) -> None:
        """Record a move.

        Parameters:
            x: The new X position.
            y: The new Y position.
        """
        self.moves.append((x, y))

    def present(self) -> None:
        """Record a request to bring the window to the front."""
        self.presents += 1


class RecordingCanvas:
    """Stands in for ``DataCanvas`` in ``process_data``: records each sample, or fails with ``error``."""

    def __init__(self, error: Optional[Exception] = None) -> None:
        """Create the canvas.

        Parameters:
            error: Raised by ``draw_data`` when set.
        """
        self.samples: list[Any] = []
        self.error = error

    def draw_data(self, data: Any) -> None:
        """Record the sample, or raise the configured error.

        Parameters:
            data: The decoded JSON sample.

        Raises:
            Exception: ``self.error``, when set.
        """
        if self.error is not None:
            raise self.error
        self.samples.append(data)


@dataclass
class FakeGeometry:
    """The two ``Gdk.Rectangle`` fields read from the monitor geometry."""

    width: int
    height: int


class FakeMonitor:
    """A ``Gdk.Monitor`` with a fixed geometry."""

    def __init__(self, width: int, height: int) -> None:
        """Create the monitor.

        Parameters:
            width: Screen width in pixels.
            height: Screen height in pixels.
        """
        self.geometry = FakeGeometry(width, height)

    def get_geometry(self) -> FakeGeometry:
        """Return the fixed geometry.

        Raises:
            None

        Returns:
            FakeGeometry: The screen size.
        """
        return self.geometry


class FakeDisplay:
    """A ``Gdk.Display`` whose primary monitor has a fixed size, or is missing (``monitor=None``)."""

    def __init__(self, monitor: Optional[FakeMonitor]) -> None:
        """Create the display.

        Parameters:
            monitor: The primary monitor, or ``None`` to simulate a display without one.
        """
        self.monitor = monitor

    def get_primary_monitor(self) -> Optional[FakeMonitor]:
        """Return the configured primary monitor.

        Raises:
            None

        Returns:
            Optional[FakeMonitor]: The monitor, or ``None``.
        """
        return self.monitor


class FakeIOSource:
    """A ``GLib.IOChannel`` whose ``read_line`` returns ``result`` or raises ``error``."""

    def __init__(self, result: Sequence[Any] = (), error: Optional[Exception] = None) -> None:
        """Create the source.

        Parameters:
            result: The tuple ``read_line`` returns (its length varies across PyGObject versions).
            error: Raised by ``read_line`` when set.
        """
        self.result = tuple(result)
        self.error = error

    def read_line(self) -> tuple[Any, ...]:
        """Return the configured result, or raise the configured error.

        Raises:
            Exception: ``self.error``, when set.

        Returns:
            tuple[Any, ...]: The configured result.
        """
        if self.error is not None:
            raise self.error
        return self.result


# --- Builders ------------------------------------------------------------------------------------


def glade_window_size(glade_file: str) -> tuple[int, int]:
    """Read the monitor window's default size from the glade file (the size the placement assumes).

    Parameters:
        glade_file: Path to ``monitor_window.glade``.

    Raises:
        ValueError: When the window or its size properties are missing.

    Returns:
        tuple[int, int]: ``(default-width, default-height)``.
    """
    root = ET.parse(glade_file).getroot()
    window = root.find(".//object[@id='monitor_window']")
    if window is None:
        raise ValueError("monitor_window not found in glade file")
    props = {p.get("name"): p.text for p in window.findall("property")}
    return int(cast(str, props["default-width"])), int(cast(str, props["default-height"]))


def dimensions_of(
    width: int = 500, height: int = 300, margins: tuple[int, int, int, int] = (40, 40, 20, 10)
) -> cg.Dimensions:
    """Build ``Dimensions`` with the size fields already computed, as ``update_size`` would.

    Parameters:
        width: Allocated width; distinct from ``height`` so a swapped axis shows.
        height: Allocated height.
        margins: ``(left, right, bottom, top)``, all distinct by default for the same reason.

    Raises:
        None

    Returns:
        Dimensions: The ready-to-use dimensions.
    """
    d = cg.Dimensions(*margins)
    d.width, d.height = width, height
    d.graph_width = width - d.margin_left - d.margin_right
    d.graph_height = height - d.margin_top - d.margin_bottom
    return d


def series_of(
    name: str = "gpu",
    color: str = "#0ed815",
    fmt: Optional[Formatter] = None,
    builder: Optional[Any] = None,
    check_str: Optional[str] = None,
) -> cg.DataSeries:
    """Build a ``DataSeries`` backed by real GTK labels.

    Parameters:
        name: Series key in the data samples; also selects the ``label_<name>`` object.
        color: Line color; override it per series so crossed colors are visible.
        fmt: Label formatter; defaults to ``"<name>=<value>@<precision>"`` so a test can see both
            the value and the precision the production code passed.
        builder: Builder to read the label from; a fresh ``LabelBuilder`` by default.
        check_str: Visibility toggle label; defaults to ``name.upper()``.

    Raises:
        None

    Returns:
        DataSeries: The series.
    """
    formatter: Formatter = fmt if fmt is not None else (lambda v, x: f"{name}={v}@{x}")
    return cg.DataSeries(name, color, builder or LabelBuilder(), formatter, check_str or name.upper())


def axis_of(
    direction: "cg.DataCairoAxis.AxisDirection",
    series: Iterable[cg.DataSeries],
    steps: int = 2,
    rng: tuple[float, float] = (0, 100),
    lbl_fn: Optional[Callable[..., None]] = None,
    name: str = "axis",
    color: str = "#ffffff",
) -> cg.DataCairoAxis:
    """Build a ``DataCairoAxis``.

    Parameters:
        direction: ``axis_direction.UP_TO_DOWN`` (value axis) or ``LEFT_TO_RIGHT`` (time axis).
        series: The series attached to the axis.
        steps: Grid steps.
        rng: Value range; its max scales the series Y coordinates.
        lbl_fn: Label callback; a no-op by default.
        name: Axis name.
        color: Axis color.

    Raises:
        None

    Returns:
        DataCairoAxis: The axis.
    """
    props: cg.DataCairoAxis.AxisProps = {"steps": steps, "direction": direction}
    return cg.DataCairoAxis(name, color, rng, set(series), props, lbl_fn or (lambda *_: None))


def canvas_of(
    axes: Iterable[cg.DataCairoAxis],
    max_history: int = 5,
    graph: Optional[Gtk.DrawingArea] = None,
    color: str = "#000000",
    grid_color: str = "#336699",
) -> cg.DataCanvas:
    """Build a ``DataCanvas`` over ``axes``.

    Parameters:
        axes: The grid axes.
        max_history: Points kept and drawn.
        graph: The drawing area; a ``RecordingGraphArea`` by default so redraws can be counted.
        color: Background color.
        grid_color: Grid line color.

    Raises:
        None

    Returns:
        DataCanvas: The canvas, with an empty history.
    """
    grid = cg.DataCairoGrid("grid", grid_color, set(axes))
    return cg.DataCanvas("bg", color, graph or RecordingGraphArea(), grid, dimensions_of(), max_history)


def monitor_nav_of(
    args: Optional[Any] = None,
    window: Optional[Any] = None,
    graph_area: Optional[Any] = None,
) -> monitor_module.MonitorNav:
    """Build a ``MonitorNav`` without running its constructor (no argv parsing, widgets or stdin watch).

    For the methods that only read ``args``, ``window`` and ``graph_area``. Constructor behavior is
    tested on real instances (see the ``make_monitor`` fixture).

    Parameters:
        args: The parsed ``AppletArgs``; defaults to ``AppletArgs()``.
        window: The window double; a ``RecordingWindow`` by default.
        graph_area: The canvas double; a ``RecordingCanvas`` by default.

    Raises:
        None

    Returns:
        MonitorNav: The partially initialized monitor.
    """
    nav = object.__new__(monitor_module.MonitorNav)
    # Name-mangled private attributes, the same ones the properties read
    nav._MonitorNav__args = args if args is not None else monitor_module.AppletArgs()  # type: ignore[attr-defined]
    nav._MonitorNav__window = window if window is not None else RecordingWindow()  # type: ignore[attr-defined]
    nav._MonitorNav__graph_area = graph_area if graph_area is not None else RecordingCanvas()  # type: ignore[attr-defined]
    return nav


def coords_for(
    d: cg.Dimensions, series: dict[str, Sequence[Optional[float]]], x0: float = 100.0, dx: float = 10.0
) -> None:
    """Fill ``d.coords`` with points whose Y values are given per series (``None`` = unavailable).

    Parameters:
        d: The dimensions to fill.
        series: ``{series name: [y, ...]}``; every list must have the same length.
        x0: X of the first point.
        dx: X distance between points.

    Raises:
        ValueError: When the series have different lengths.
    """
    lengths = {len(values) for values in series.values()}
    if len(lengths) != 1:
        raise ValueError(f"series lengths differ: {lengths}")
    d.coords.clear()
    for i in range(lengths.pop()):
        d.coords.append(
            {
                "x": x0 + i * dx,
                "ts": f"t{i}",
                "raw": {},
                "step_x": dx,
                "data_series": {name: values[i] for name, values in series.items()},
            }
        )
