"""Tests for ``DataCairoAxis`` (label steps, series drawing) and ``DataCairoGrid`` (guide lines)."""

from typing import Any

import pytest

import colored_graph as cg
from colored_graph import axis_direction
from doubles import RecordingContext, axis_of, coords_for, dimensions_of, series_of

GRID_COLOR = "#336699"


def test_all_identical_returns_the_shared_value_or_none_when_empty() -> None:
    """The steps shared by every active axis are returned; with no axis there is none."""
    grid = cg.DataCairoGrid("grid", GRID_COLOR, set())
    assert grid._all_identical([4, 4, 4]) == 4
    assert grid._all_identical([]) is None


def test_all_identical_rejects_mixed_values() -> None:
    """Axes that disagree on their steps cannot share guide lines: that is an explicit error."""
    grid = cg.DataCairoGrid("grid", GRID_COLOR, set())
    with pytest.raises(ValueError) as error:
        grid._all_identical([4, 5])
    assert str(error.value) == "Not all values are identical"


@pytest.mark.parametrize("steps", [1, 3, 9], ids=lambda s: f"steps={s}")
def test_axis_draws_one_label_per_step_with_start_and_end_edges(steps: int) -> None:
    """An axis with ``n`` steps asks for ``n + 1`` labels at ratios ``i / n``: the first marked as the
    start edge, the last as the end edge and the rest as inner ones."""
    calls: list[tuple[float, Any]] = []
    axis = axis_of(axis_direction.UP_TO_DOWN, [], steps=steps, lbl_fn=lambda _inst, _cr, _d, r, e: calls.append((r, e)))

    axis.draw(RecordingContext().as_cairo(), dimensions_of())

    expected_edges = (
        [cg.DataCairoAxis.Edge.START] + [cg.DataCairoAxis.Edge.INNER] * (steps - 1) + [cg.DataCairoAxis.Edge.END]
    )
    assert [r for r, _ in calls] == pytest.approx([i / steps for i in range(steps + 1)])
    assert [e for _, e in calls] == expected_edges


def test_axis_only_draws_its_visible_series() -> None:
    """A hidden series is not drawn by its axis; visible ones are, each in its own color."""
    shown = series_of("gpu", color="#ff0000")
    hidden = series_of("fan", color="#0000ff")
    hidden.show = False
    d = dimensions_of()
    coords_for(d, {"gpu": [10.0, 20.0], "fan": [30.0, 40.0]})
    cr = RecordingContext()

    axis_of(axis_direction.UP_TO_DOWN, [shown, hidden]).draw(cr.as_cairo(), d)

    colors = cr.named("set_source_rgba")
    assert ("set_source_rgba", 1.0, 0.0, 0.0, 1.0) in colors
    assert ("set_source_rgba", 0.0, 0.0, 1.0, 1.0) not in colors
    assert [op for op in cr.named("move_to", "line_to") if op[2] in (30.0, 40.0)] == []


def test_grid_draws_full_width_horizontal_lines_and_inner_vertical_lines() -> None:
    """Value axes with ``n`` steps give ``n + 1`` horizontal lines across the graph (0 at the bottom);
    the time axis with ``m`` steps gives only the ``m - 1`` inner vertical lines, never the borders."""
    gpu = series_of("gpu")
    grid = cg.DataCairoGrid(
        "grid",
        GRID_COLOR,
        {axis_of(axis_direction.UP_TO_DOWN, [gpu], steps=2), axis_of(axis_direction.LEFT_TO_RIGHT, [gpu], steps=4)},
    )
    d = dimensions_of()
    cr = RecordingContext()

    grid.draw(cr.as_cairo(), d)

    horizontal = [
        ((d.margin_left, y), (d.width - d.margin_right, y))
        for y in (d.margin_top + d.graph_height * (1 - i / 2) for i in range(3))
    ]
    vertical = [
        ((x, d.margin_top), (x, d.height - d.margin_bottom))
        for x in (d.margin_left + d.graph_width * i / 4 for i in range(1, 4))
    ]
    assert cr.segments() == horizontal + vertical


def test_grid_skips_axes_whose_series_are_all_hidden() -> None:
    """When every series of the axes is hidden there is nothing to guide: no line and no label."""
    gpu = series_of("gpu")
    gpu.show = False
    labels: list[float] = []
    grid = cg.DataCairoGrid(
        "grid",
        GRID_COLOR,
        {
            axis_of(axis_direction.UP_TO_DOWN, [gpu], lbl_fn=lambda *a: labels.append(a[3])),
            axis_of(axis_direction.LEFT_TO_RIGHT, [gpu], lbl_fn=lambda *a: labels.append(a[3])),
        },
    )
    cr = RecordingContext()

    grid.draw(cr.as_cairo(), dimensions_of())

    assert cr.segments() == []
    assert labels == []


def test_grid_with_value_axes_disagreeing_on_steps_fails() -> None:
    """Two visible value axes with different steps cannot share horizontal lines; the error propagates
    and no line is drawn."""
    gpu, temp = series_of("gpu"), series_of("temp")
    grid = cg.DataCairoGrid(
        "grid",
        GRID_COLOR,
        {axis_of(axis_direction.UP_TO_DOWN, [gpu], steps=2), axis_of(axis_direction.UP_TO_DOWN, [temp], steps=3)},
    )
    cr = RecordingContext()

    with pytest.raises(ValueError) as error:
        grid.draw(cr.as_cairo(), dimensions_of())

    assert str(error.value) == "Not all values are identical"
    assert cr.segments() == []


@pytest.mark.parametrize(("width", "height"), [(80, 300), (500, 30)], ids=["no-width", "no-height"])
def test_grid_refuses_to_draw_in_a_graph_without_area(width: int, height: int, capsys: pytest.CaptureFixture) -> None:
    """A graph area with no width or no height is an explicit error naming both sizes, and nothing is drawn."""
    d = dimensions_of(width=width, height=height)
    grid = cg.DataCairoGrid("grid", GRID_COLOR, {axis_of(axis_direction.UP_TO_DOWN, [series_of("gpu")])})
    cr = RecordingContext()

    with pytest.raises(RuntimeError) as error:
        grid.draw(cr.as_cairo(), d)

    assert (
        str(error.value) == f"Graph dimensions too small to draw grid. width={d.graph_width}, height={d.graph_height}"
    )
    assert capsys.readouterr().err == "Graph dimensions too small to draw grid.\n"
    assert cr.ops == []


@pytest.mark.parametrize(
    ("align_right", "expected_x"), [(True, 200 - 3 * 6.0 - 2), (False, 200 + 2)], ids=["right", "left"]
)
def test_axis_text_ends_or_starts_two_pixels_from_its_anchor(align_right: bool, expected_x: float) -> None:
    """Right-aligned labels end 2 px before the anchor, left-aligned ones start 2 px after it; both are
    vertically centered on it and drawn in the axis color."""
    axis = axis_of(axis_direction.UP_TO_DOWN, [], color="#ff8000")
    cr = RecordingContext()

    axis.draw_text(cr.as_cairo(), "42%", 200, 100, align_right=align_right)

    assert cr.ops == [
        ("set_source_rgba", 1.0, 128 / 255, 0.0, 1.0),
        ("text_extents", "42%"),
        ("move_to", expected_x, 100 + RecordingContext.TEXT_HEIGHT / 2),
        ("show_text", "42%"),
    ]
