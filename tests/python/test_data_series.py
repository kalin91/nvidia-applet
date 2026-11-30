"""Tests for ``DataSeries``: label lookup, value formatting, label markup, visibility toggle and drawing."""

from typing import Optional

import pytest

import colored_graph as cg
from doubles import LabelBuilder, RecordingContext, RecordingGraphArea, coords_for, dimensions_of, series_of


def test_series_reads_its_own_label_from_the_builder() -> None:
    """Each series binds the ``label_<name>`` widget, and names it the same for CSS targeting."""
    builder = LabelBuilder()
    series_of("fan", builder=builder)

    assert list(builder.labels) == ["label_fan"]
    assert builder.labels["label_fan"].get_name() == "label_fan"


def test_series_without_its_label_in_the_ui_fails_with_the_missing_object() -> None:
    """A UI file that lacks ``label_<name>`` is not silently tolerated: construction fails on the
    missing object instead of producing a series that would crash on its first update."""
    with pytest.raises(AttributeError) as error:
        series_of("fan", builder=LabelBuilder(missing={"label_fan"}))

    assert str(error.value) == "'NoneType' object has no attribute 'set_name'"


@pytest.mark.parametrize(("value", "precision"), [(42.5, 1), (0, 0), (None, 2)], ids=["value", "zero", "unavailable"])
def test_format_passes_the_series_own_value_and_the_precision(value: Optional[float], precision: int) -> None:
    """The formatter receives this series' value (not another series' one), unchanged — a 0 stays 0
    and an unavailable metric stays ``None`` — together with the requested precision."""
    received: list[tuple[Optional[float], int]] = []

    def fmt(v: Optional[float], x: int) -> str:
        """Record the call."""
        received.append((v, x))
        return "text"

    series = series_of("fan", fmt=fmt)
    series.format({"fan": value, "gpu": 77, "temp": 55}, precision)

    assert received == [(value, precision)]


def test_update_label_sets_the_formatted_text_in_the_series_color() -> None:
    """The label shows the formatter's text at precision 0, wrapped in the series color as Pango
    ``#rrggbbaa``, replacing any previous markup."""
    builder = LabelBuilder()
    series = series_of("gpu", color="#0ed815", fmt=lambda v, x: f"GPU: {v:.{x}f}%", builder=builder)

    series.update_label({"gpu": 42.4, "mem": 9})
    series.update_label({"gpu": 63.0, "mem": 9})

    label = builder.labels["label_gpu"]
    assert label.get_label() == "<span color='#0ed815ff'>GPU: 63%</span>"
    assert label.get_text() == "GPU: 63%"


def test_toggle_hides_and_shows_the_series_and_redraws_each_time() -> None:
    """Unchecking the toggle hides the series, checking it shows it again; both redraw the graph."""
    series = series_of("gpu")
    graph = RecordingGraphArea()
    series.add_control(graph)
    check = cg.DataSeries.get_ctrl_box().get_children()[0]

    check.set_active(False)
    assert series.show is False
    assert graph.redraws == 1

    check.set_active(True)
    assert series.show is True
    assert graph.redraws == 2


def test_draw_connects_consecutive_points_in_the_series_color() -> None:
    """Available points are joined by one path: a move to the first, lines to the rest, one stroke,
    drawn with the series color and a 2 px line."""
    series = series_of("gpu", color="#ff0000")
    d = dimensions_of()
    coords_for(d, {"gpu": [10.0, 20.0, 30.0], "mem": [90.0, 80.0, 70.0]})
    cr = RecordingContext()

    series.draw(cr.as_cairo(), d)

    assert cr.ops[0] == ("set_source_rgba", 1.0, 0.0, 0.0, 1.0)
    assert ("set_line_width", 2) in cr.ops
    assert cr.named("move_to", "line_to") == [
        ("move_to", 100.0, 10.0),
        ("line_to", 110.0, 20.0),
        ("line_to", 120.0, 30.0),
    ]
    assert cr.ops[-1] == ("stroke",)
    assert len(cr.named("stroke")) == 1


def test_draw_leaves_a_gap_at_unavailable_points_instead_of_dropping_to_zero() -> None:
    """``None`` (a metric nvidia-smi reported as ``[N/A]``) breaks the line: the path restarts after
    the gap with a move, and no segment ever reaches the missing points."""
    series = series_of("fan")
    d = dimensions_of()
    coords_for(d, {"fan": [10.0, None, None, 40.0, 50.0]})
    cr = RecordingContext()

    series.draw(cr.as_cairo(), d)

    assert cr.named("move_to", "line_to") == [
        ("move_to", 100.0, 10.0),
        ("move_to", 130.0, 40.0),
        ("line_to", 140.0, 50.0),
    ]
    gap_xs = {110.0, 120.0}
    assert not [op for op in cr.ops if len(op) > 1 and op[1] in gap_xs], f"a gap point was drawn: {cr.ops}"


def test_draw_with_every_point_unavailable_draws_nothing() -> None:
    """A metric that is never available (fan on most laptops) produces no path at all."""
    series = series_of("fan")
    d = dimensions_of()
    coords_for(d, {"fan": [None, None, None]})
    cr = RecordingContext()

    series.draw(cr.as_cairo(), d)

    assert cr.named("move_to", "line_to") == []


@pytest.mark.xfail(
    strict=True, reason="CR #13: an available point between two gaps is only a move_to, so it is invisible"
)
def test_draw_marks_an_isolated_available_point() -> None:
    """A single available sample between two unavailable ones must still leave a visible mark;
    a lone ``move_to`` strokes nothing."""
    series = series_of("fan")
    d = dimensions_of()
    coords_for(d, {"fan": [None, 30.0, None]})
    cr = RecordingContext()

    series.draw(cr.as_cairo(), d)

    drawn_at_point = [op for op in cr.ops if op[0] != "move_to" and len(op) > 2 and op[1] == 110.0]
    assert drawn_at_point, f"the isolated point at x=110 left no visible mark: {cr.ops}"
