"""Tests for ``DataCanvas``: history handling, coordinate mapping, drawing errors, tooltip and controls."""

from types import SimpleNamespace
from typing import Any, Optional

import pytest
from gi.repository import Gtk  # type: ignore

import colored_graph as cg
from colored_graph import axis_direction
from doubles import (
    LabelBuilder,
    RecordingContext,
    RecordingGraphArea,
    axis_of,
    canvas_of,
    dimensions_of,
    series_of,
)

TEMP_RANGE = (0, 110)
PCT_RANGE = (0, 100)


def standard_canvas(
    max_history: int = 5, hidden: tuple[str, ...] = (), builder: Optional[LabelBuilder] = None
) -> SimpleNamespace:
    """Build a canvas wired like the monitor: temperature on a 0-110 axis, gpu and fan on a 0-100 axis,
    and a time axis holding every series.

    Parameters:
        max_history: Points kept and drawn.
        hidden: Names of series whose visibility toggle is off.
        builder: Label builder, to read the labels back.

    Raises:
        None

    Returns:
        SimpleNamespace: ``canvas``, ``series`` (by name) and ``graph``.
    """
    builder = builder or LabelBuilder()
    series = {
        name: series_of(name, color=color, builder=builder)
        for name, color in (("temp", "#f51717"), ("gpu", "#0ed815"), ("fan", "#7805e4"))
    }
    for name in hidden:
        series[name].show = False
    graph = RecordingGraphArea()
    canvas = canvas_of(
        [
            axis_of(axis_direction.UP_TO_DOWN, [series["temp"]], rng=TEMP_RANGE, name="axis_temp"),
            axis_of(axis_direction.UP_TO_DOWN, [series["gpu"], series["fan"]], rng=PCT_RANGE, name="axis_pct"),
            axis_of(axis_direction.LEFT_TO_RIGHT, list(series.values()), rng=(60, 0), name="axis_x"),
        ],
        max_history=max_history,
        graph=graph,
    )
    return SimpleNamespace(canvas=canvas, series=series, graph=graph, builder=builder)


def sample(i: int, **overrides: Any) -> dict[str, Any]:
    """Build a history sample whose every field is distinct per ``i`` (so crossed samples show).

    Parameters:
        i: Sample number.
        overrides: Fields to replace, e.g. ``fan=None``.

    Raises:
        None

    Returns:
        dict[str, Any]: The sample, as the applet sends it.
    """
    data: dict[str, Any] = {"ts": f"2026/11/30_13:36:{i:02d}.558", "temp": 40 + i, "gpu": 10 + i, "fan": 30 + i}
    data.update(overrides)
    return data


def y_for(d: cg.Dimensions, value: float, rng: tuple[float, float]) -> float:
    """The Y a value must land on: 0 at the bottom of the graph, the axis max at the top.

    Parameters:
        d: Graph dimensions.
        value: Metric value.
        rng: The axis range; only its max scales.

    Raises:
        None

    Returns:
        float: The expected Y.
    """
    return d.margin_top + d.graph_height * (1 - value / rng[1])


# --- coordinates ---------------------------------------------------------------------------------


def test_coords_map_each_series_on_its_own_axis_range() -> None:
    """Temperature scales against 110 and percentages against 100, so the same value lands at two
    different heights; a 0 lands on the bottom line and is not treated as unavailable."""
    env = standard_canvas()
    d = dimensions_of()
    env.canvas.history.append(sample(1, temp=55, gpu=55, fan=0))

    env.canvas._calculate_coords(d)

    ys = d.coords[0]["data_series"]
    assert ys == {
        "temp": y_for(d, 55, TEMP_RANGE),
        "gpu": y_for(d, 55, PCT_RANGE),
        "fan": d.margin_top + d.graph_height,
    }
    assert ys["temp"] != ys["gpu"], "temperature was scaled against the percentage axis"
    assert ys["fan"] is not None


def test_coords_keep_unavailable_values_as_none_instead_of_zero() -> None:
    """``None`` stays ``None`` (a gap), never the Y of 0."""
    env = standard_canvas()
    d = dimensions_of()
    env.canvas.history.append(sample(1, fan=None))

    env.canvas._calculate_coords(d)

    fan_y = d.coords[0]["data_series"]["fan"]
    assert fan_y is None
    assert fan_y != d.margin_top + d.graph_height


def test_coords_are_right_aligned_newest_first_and_evenly_spaced() -> None:
    """The newest sample sits on the right edge and older ones step left by ``graph_width / (max - 1)``."""
    env = standard_canvas(max_history=5)
    d = dimensions_of()
    history = [sample(i) for i in range(3)]
    env.canvas.history.extend(history)

    env.canvas._calculate_coords(d)

    step = d.graph_width / (5 - 1)
    right = d.width - d.margin_right
    assert [pt["x"] for pt in d.coords] == [right, right - step, right - 2 * step]
    assert [pt["raw"] for pt in d.coords] == list(reversed(history))
    assert all(pt["step_x"] == step for pt in d.coords)


def test_coords_only_cover_the_last_max_history_samples() -> None:
    """With more history than fits, only the newest ``max_history`` samples are placed."""
    env = standard_canvas(max_history=3)
    d = dimensions_of()
    history = [sample(i) for i in range(7)]
    env.canvas.history.extend(history)

    env.canvas._calculate_coords(d)

    assert [pt["raw"] for pt in d.coords] == list(reversed(history[-3:]))


def test_coords_with_a_single_point_history_do_not_divide_by_zero() -> None:
    """``max_history == 1`` uses the whole graph width as the step instead of dividing by zero."""
    env = standard_canvas(max_history=1)
    d = dimensions_of()
    env.canvas.history.append(sample(1))

    env.canvas._calculate_coords(d)

    assert [pt["step_x"] for pt in d.coords] == [d.graph_width]


@pytest.mark.parametrize(
    ("ts", "shown"),
    [("2026/11/30_13:36:57.558", "13:36:57"), ("garbage", "garbage"), ("", "N/A"), (None, "N/A")],
    ids=["applet-format", "unexpected-format", "empty", "missing"],
)
def test_coords_show_the_time_of_day_or_a_fallback(ts: Optional[str], shown: str) -> None:
    """The tooltip time is the ``HH:MM:SS`` part of the applet timestamp; an unexpected format is kept
    as is, and a missing or empty one shows ``N/A``."""
    env = standard_canvas()
    d = dimensions_of()
    data = sample(1)
    if ts is None:
        del data["ts"]
    else:
        data["ts"] = ts
    env.canvas.history.append(data)

    env.canvas._calculate_coords(d)

    assert d.coords[0]["ts"] == shown


def test_coords_of_an_empty_history_clear_the_previous_ones() -> None:
    """Stale coordinates from a previous draw are removed when there is nothing to place."""
    env = standard_canvas()
    d = dimensions_of()
    env.canvas.history.append(sample(1))
    env.canvas._calculate_coords(d)
    env.canvas.history.clear()

    env.canvas._calculate_coords(d)

    assert d.coords == []


def test_coords_only_include_series_of_value_axes() -> None:
    """Y values come from the value (up-to-down) axes only; a series attached solely to the time axis
    gets no Y."""
    on_value_axis = series_of("gpu")
    only_on_time_axis = series_of("mem")
    canvas = canvas_of(
        [
            axis_of(axis_direction.UP_TO_DOWN, [on_value_axis]),
            axis_of(axis_direction.LEFT_TO_RIGHT, [on_value_axis, only_on_time_axis]),
        ]
    )
    d = dimensions_of()
    canvas.history.append({"ts": "", "gpu": 10, "mem": 20})

    canvas._calculate_coords(d)

    assert set(d.coords[0]["data_series"]) == {"gpu"}


# --- history -------------------------------------------------------------------------------------


def test_draw_data_keeps_the_newest_max_history_samples_updates_labels_and_redraws() -> None:
    """Each sample is appended, the oldest is dropped beyond ``max_history``, every series label shows
    the newest sample and every sample requests a redraw."""
    env = standard_canvas(max_history=3)
    samples = [sample(i) for i in range(5)]

    for data in samples:
        env.canvas.draw_data(data)

    assert env.canvas.history == samples[-3:]
    assert env.graph.redraws == 5
    newest = samples[-1]
    for name in ("temp", "gpu", "fan"):
        label = env.builder.labels[f"label_{name}"]
        assert label.get_text() == f"{name}={newest[name]}@0", f"label_{name} does not show the newest sample"


# --- drawing -------------------------------------------------------------------------------------


def test_draw_wraps_any_drawing_error_with_its_cause(capsys: pytest.CaptureFixture) -> None:
    """A failure while drawing is raised as ``RuntimeError`` carrying the original message and printed;
    the background was already filled but no grid line was drawn."""
    env = standard_canvas()
    d = dimensions_of(width=80)  # graph width = 80 - 40 - 40 = 0
    cr = RecordingContext()

    with pytest.raises(RuntimeError) as error:
        env.canvas.draw(cr.as_cairo(), d)

    cause = f"Graph dimensions too small to draw grid. width=0, height={d.graph_height}"
    assert str(error.value) == f"Error during draw: {cause}"
    assert capsys.readouterr().err.splitlines() == [
        "Graph dimensions too small to draw grid.",
        f"Error during draw: {cause}",
    ]
    assert cr.named("fill") == [("fill",)]
    assert cr.named("stroke") == []


def test_tooltip_lists_the_time_and_every_shown_series_at_precision_one() -> None:
    """Hovering a sample shows its time and one line per *visible* series, formatted at precision 1
    (an unavailable value is passed as ``None``); hidden series are left out."""
    env = standard_canvas(hidden=("temp",))
    d = dimensions_of()
    env.canvas.history.extend([sample(1), sample(2, fan=None)])
    env.canvas._calculate_coords(d)
    env.canvas._on_mouse_move(None, SimpleNamespace(x=d.coords[0]["x"]))
    cr = RecordingContext()

    env.canvas._draw_tooltip(cr.as_cairo(), d)

    texts = cr.shown_texts()
    assert texts[0] == "Time: 13:36:02"
    assert sorted(texts[1:]) == ["fan=None@1", "gpu=12@1"]
    assert not [t for t in texts if t.startswith("temp=")], "a hidden series is listed in the tooltip"


def test_tooltip_is_not_drawn_when_the_mouse_is_outside_the_samples() -> None:
    """No tooltip is drawn to the left of the oldest placed sample."""
    env = standard_canvas()
    d = dimensions_of()
    env.canvas.history.extend([sample(1), sample(2)])
    env.canvas._calculate_coords(d)
    env.canvas._on_mouse_move(None, SimpleNamespace(x=d.coords[-1]["x"] - 1))
    cr = RecordingContext()

    env.canvas._draw_tooltip(cr.as_cairo(), d)

    assert cr.ops == []


def test_tooltip_with_two_time_axes_is_rejected(capsys: pytest.CaptureFixture) -> None:
    """The tooltip supports exactly one time axis; a second one is an explicit error, not a guess."""
    gpu = series_of("gpu")
    canvas = canvas_of(
        [
            axis_of(axis_direction.UP_TO_DOWN, [gpu]),
            axis_of(axis_direction.LEFT_TO_RIGHT, [gpu], name="x1"),
            axis_of(axis_direction.LEFT_TO_RIGHT, [gpu], name="x2"),
        ]
    )
    d = dimensions_of()
    canvas.history.extend([{"ts": "", "gpu": 1}, {"ts": "", "gpu": 2}])
    canvas._calculate_coords(d)
    canvas._on_mouse_move(None, SimpleNamespace(x=d.coords[0]["x"]))

    with pytest.raises(RuntimeError) as error:
        canvas._draw_tooltip(RecordingContext().as_cairo(), d)

    message = "Tooltip logic currently only supports exactly 1 leftToRight axis."
    assert str(error.value) == message
    assert capsys.readouterr().err == f"{message}\n"


def test_mouse_moves_are_ignored_until_two_samples_exist() -> None:
    """With fewer than two samples there is no line to hover: the position is not tracked and no
    redraw is requested. From two samples on, both happen."""
    env = standard_canvas()
    env.canvas.history.append(sample(1))
    env.canvas._on_mouse_move(None, SimpleNamespace(x=321.0))
    assert env.canvas.mouse_x == 0.0
    assert env.graph.redraws == 0

    env.canvas.history.append(sample(2))
    env.canvas._on_mouse_move(None, SimpleNamespace(x=321.0))
    assert env.canvas.mouse_x == 321.0
    assert env.graph.redraws == 1


# --- controls ------------------------------------------------------------------------------------


def test_add_controls_packs_one_toggle_per_series_under_the_graph() -> None:
    """Every series gets a checked toggle labelled with its name, and the toggle box is packed in the
    graph's parent box."""
    env = standard_canvas()
    parent = Gtk.Box()
    parent.pack_start(env.graph, True, True, 0)

    env.canvas.add_controls()

    box = cg.DataSeries.get_ctrl_box()
    assert box.get_parent() is parent
    toggles = box.get_children()
    assert sorted(t.get_label() for t in toggles) == ["FAN", "GPU", "TEMP"]
    assert all(t.get_active() for t in toggles)


def test_add_controls_without_a_parent_box_fails_after_creating_the_toggles() -> None:
    """A graph outside a ``Gtk.Box`` cannot host the toggles: an explicit error is raised. The toggles
    were already created by then, but the box was not packed anywhere."""
    env = standard_canvas()

    with pytest.raises(RuntimeError) as error:
        env.canvas.add_controls()

    assert str(error.value) == "Graph has no parent Box to add controls to."
    box = cg.DataSeries.get_ctrl_box()
    assert box.get_parent() is None
    assert len(box.get_children()) == 3


def test_dimensions_follow_the_allocated_widget_size_minus_the_margins() -> None:
    """On every draw the graph area is the widget's allocation minus each margin."""
    widget = SimpleNamespace(get_allocated_width=lambda: 640, get_allocated_height=lambda: 360)
    d = cg.Dimensions(40, 30, 20, 10)

    assert d.update_size(widget) is d  # type: ignore[arg-type]
    assert (d.width, d.height, d.graph_width, d.graph_height) == (640, 360, 640 - 40 - 30, 360 - 10 - 20)
