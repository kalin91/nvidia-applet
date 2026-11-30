"""Tests for where the monitor window opens (``setup_window_position``) and the axis label callbacks."""

from typing import Any, Optional

import pytest
from gi.repository import Gdk  # type: ignore

import colored_graph as cg
import monitor as monitor_module
from conftest import GLADE_FILE
from doubles import (
    FakeDisplay,
    FakeMonitor,
    RecordingContext,
    RecordingWindow,
    dimensions_of,
    glade_window_size,
    monitor_nav_of,
)

SCREEN_W, SCREEN_H = 1920, 1080
WIN_W, WIN_H = glade_window_size(str(GLADE_FILE))  # the size the placement assumes
MARGIN = 5  # gap between panel and window


def place(monkeypatch: pytest.MonkeyPatch, display: Optional[FakeDisplay] = None, **args: Any) -> RecordingWindow:
    """Run ``setup_window_position`` for an applet at the given position and return the window.

    Parameters:
        monkeypatch: The per-test monkeypatch fixture.
        display: The display to place the window on; a 1920x1080 screen by default.
        args: ``AppletArgs`` overrides (``x``, ``y``, ``width``, ``height``, ``orientation``).

    Raises:
        RuntimeError: Whatever ``setup_window_position`` raises.

    Returns:
        RecordingWindow: The window, with the recorded moves.
    """
    screen = display if display is not None else FakeDisplay(FakeMonitor(SCREEN_W, SCREEN_H))
    monkeypatch.setattr(Gdk.Display, "get_default", staticmethod(lambda: screen))
    window = RecordingWindow()
    monitor_nav_of(args=monitor_module.AppletArgs(**args), window=window).setup_window_position()
    return window


@pytest.mark.parametrize(
    ("orientation", "applet", "expected"),
    [
        (0, (700, 0, 80, 30), (700 + 80 / 2 - WIN_W / 2, 0 + 30 + MARGIN)),
        (1, (700, 1050, 80, 30), (700 + 80 / 2 - WIN_W / 2, 1050 - WIN_H - MARGIN)),
        (2, (0, 400, 40, 90), (0 + 40 + MARGIN, 400 + 90 / 2 - WIN_H / 2)),
        (3, (1880, 400, 40, 90), (1880 - WIN_W - MARGIN, 400 + 90 / 2 - WIN_H / 2)),
    ],
    ids=["top-panel", "bottom-panel", "left-panel", "right-panel"],
)
def test_window_opens_next_to_the_applet_on_the_panel_side(
    monkeypatch: pytest.MonkeyPatch, orientation: int, applet: tuple, expected: tuple
) -> None:
    """The window opens beside the applet, away from the panel, centered on the applet along the
    panel, with a 5 px gap."""
    x, y, w, h = applet

    window = place(monkeypatch, x=x, y=y, width=w, height=h, orientation=orientation)

    assert window.moves == [(int(expected[0]), int(expected[1]))]


@pytest.mark.parametrize(
    ("orientation", "applet", "expected"),
    [
        (0, (1900, 0, 20, 30), (SCREEN_W - WIN_W, 0 + 30 + MARGIN)),
        (1, (0, 1050, 20, 30), (0, 1050 - WIN_H - MARGIN)),
        (2, (0, 1060, 40, 20), (0 + 40 + MARGIN, SCREEN_H - WIN_H)),
        (1, (700, 100, 80, 30), (700 + 80 / 2 - WIN_W / 2, 0)),
    ],
    ids=["past-right-edge", "past-left-edge", "past-bottom-edge", "past-top-edge"],
)
def test_window_is_clamped_inside_the_screen(
    monkeypatch: pytest.MonkeyPatch, orientation: int, applet: tuple, expected: tuple
) -> None:
    """A position that would leave the window partly off screen is pulled back to the nearest edge."""
    x, y, w, h = applet

    window = place(monkeypatch, x=x, y=y, width=w, height=h, orientation=orientation)

    assert window.moves == [(int(expected[0]), int(expected[1]))]
    mx, my = window.moves[0]
    assert 0 <= mx <= SCREEN_W - WIN_W and 0 <= my <= SCREEN_H - WIN_H, f"window at {window.moves[0]} leaves the screen"


@pytest.mark.parametrize(
    ("display", "message"),
    [(None, "Unable to get default display."), (FakeDisplay(None), "Unable to get primary monitor.")],
    ids=["no-display", "no-primary-monitor"],
)
def test_window_placement_without_a_screen_fails_before_moving(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture, display: Optional[FakeDisplay], message: str
) -> None:
    """Without a display or a primary monitor there is no screen to place on: ``RuntimeError`` with the
    reason, printed, and the window is never moved."""
    window = RecordingWindow()
    monkeypatch.setattr(Gdk.Display, "get_default", staticmethod(lambda: display))
    nav = monitor_nav_of(window=window)

    with pytest.raises(RuntimeError) as error:
        nav.setup_window_position()

    assert str(error.value) == message
    assert capsys.readouterr().err == f"Error: {message}\n"
    assert window.moves == []


# --- axis labels ---------------------------------------------------------------------------------


class RecordingAxis:
    """Stands in for the axis a label callback draws through; records ``draw_text`` calls."""

    color = (0.25, 0.5, 0.75, 1.0)

    def __init__(self) -> None:
        """Start with no recorded label."""
        self.texts: list[tuple[str, float, float, bool]] = []

    def draw_text(self, _cr: Any, text: str, x: float, y: float, align_right: bool) -> None:
        """Record the label.

        Parameters:
            _cr: The Cairo context (unused).
            text: Label text.
            x: Anchor X.
            y: Anchor Y.
            align_right: Whether the text ends at ``x``.
        """
        self.texts.append((text, x, y, align_right))


@pytest.mark.parametrize(
    ("unit", "ratio", "text"),
    [("C", 0.5, f"{int(0.5 * 110)}°C"), ("F", 0.5, f"{int(int(0.5 * 110) * 9 / 5 + 32)}°F"), ("F", 0.0, "32°F")],
    ids=["celsius", "fahrenheit", "zero-in-fahrenheit"],
)
def test_temperature_axis_labels_scale_to_110_in_the_selected_unit(unit: str, ratio: float, text: str) -> None:
    """Temperature labels span 0-110 °C, are converted for Fahrenheit, and sit right-aligned on the
    left margin at the ratio's height."""
    axis, d = RecordingAxis(), dimensions_of()
    nav = monitor_nav_of(args=monitor_module.AppletArgs(temp_unit=unit))

    nav.temp_label_text(axis, RecordingContext().as_cairo(), d, ratio, cg.DataCairoAxis.Edge.INNER)  # type: ignore[arg-type]

    assert axis.texts == [(text, d.margin_left, d.margin_top + d.graph_height * (1 - ratio), True)]


def test_percentage_axis_labels_sit_left_aligned_on_the_right_margin() -> None:
    """Percentage labels show the ratio as a whole percent, left-aligned after the graph's right edge."""
    axis, d = RecordingAxis(), dimensions_of()

    monitor_nav_of().pct_label_text(axis, RecordingContext().as_cairo(), d, 0.25, cg.DataCairoAxis.Edge.INNER)  # type: ignore[arg-type]

    assert axis.texts == [("25%", d.width - d.margin_right, d.margin_top + d.graph_height * 0.75, False)]


@pytest.mark.parametrize(
    ("xunit", "xlength", "ratio", "edge", "text"),
    [
        ("seconds", 60, 0.25, cg.DataCairoAxis.Edge.START, "45s"),
        ("seconds", 60, 1.0, cg.DataCairoAxis.Edge.END, "0s"),
        ("minutes", 3, 0.5, cg.DataCairoAxis.Edge.START, "1.5m"),
        ("minutes", 2, 0.0, cg.DataCairoAxis.Edge.START, "2m"),
        ("minutes", 1, 0.5, cg.DataCairoAxis.Edge.START, "30s"),
        ("hours", 3, 0.5, cg.DataCairoAxis.Edge.END, "1.5h"),
        ("hours", 2, 0.0, cg.DataCairoAxis.Edge.START, "2h"),
    ],
    ids=[
        "seconds",
        "seconds-now",
        "minutes-fraction",
        "minutes-whole",
        "under-a-minute",
        "hours-fraction",
        "hours-whole",
    ],
)
def test_time_axis_edge_labels_count_back_from_now_in_the_selected_unit(
    xunit: str, xlength: float, ratio: float, edge: Any, text: str
) -> None:
    """Edge labels show the time left until "now" (``xlength * (1 - ratio)``) in the selected unit,
    dropping a trailing ``.0`` and switching minutes below 1 to seconds; the end label is right-aligned."""
    axis, d = RecordingAxis(), dimensions_of()
    nav = monitor_nav_of(args=monitor_module.AppletArgs(xunit=xunit, xlength=xlength))

    nav.x_label_text(axis, RecordingContext().as_cairo(), d, ratio, edge)  # type: ignore[arg-type]

    expected_align = edge == cg.DataCairoAxis.Edge.END
    assert axis.texts == [(text, d.margin_left + d.graph_width * ratio, d.height - d.margin_bottom + 5, expected_align)]


def test_time_axis_inner_labels_are_centered_under_their_line() -> None:
    """Inner labels are drawn directly, centered on their grid line, in the axis color."""
    axis, d, cr = RecordingAxis(), dimensions_of(), RecordingContext()
    nav = monitor_nav_of(args=monitor_module.AppletArgs(xunit="seconds", xlength=60))

    nav.x_label_text(axis, cr.as_cairo(), d, 0.5, cg.DataCairoAxis.Edge.INNER)  # type: ignore[arg-type]

    text = "30s"
    width = len(text) * RecordingContext.CHAR_WIDTH
    x = d.margin_left + d.graph_width * 0.5
    assert axis.texts == []
    assert cr.ops == [
        ("set_source_rgba", *RecordingAxis.color),
        ("text_extents", text),
        ("move_to", x - width / 2, d.height - 5 + RecordingContext.TEXT_HEIGHT / 2),
        ("show_text", text),
    ]
