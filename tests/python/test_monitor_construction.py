"""Tests for building ``MonitorNav``: argument parsing, derived history size, label formatters, and the
ways construction can fail (bad arguments, broken UI file, unusable stdin)."""

import dataclasses
import io
from typing import Any, cast

import pytest
from gi.repository import GLib  # type: ignore

import monitor as monitor_module
from conftest import MonitorFactory
from doubles import BuilderWithout

AppletArgs = monitor_module.AppletArgs
FIELDS = dataclasses.fields(AppletArgs)

# Values that are valid for their field and differ from every default, so an ignored argument shows
SEMANTIC_OVERRIDES: dict[str, Any] = {"temp_unit": "F", "xunit": "minutes", "orientation": 3}


def non_default(field: dataclasses.Field) -> Any:
    """Return a value of the field's type that differs from its default.

    Parameters:
        field: An ``AppletArgs`` field.

    Raises:
        TypeError: For a field type this helper does not know (a new field must be handled here).

    Returns:
        Any: The value.
    """
    if field.name in SEMANTIC_OVERRIDES:
        return SEMANTIC_OVERRIDES[field.name]
    default = cast(Any, field.default)
    if field.type is float:
        return default + 7.5
    if field.type is int:
        return default + 2
    if field.type is str:
        # Deterministic and distinct per field (colors), so two crossed color arguments show
        return f"#{(FIELDS.index(field) * 0x0F1E2D + 0x102030) % 0xFFFFFF:06x}"
    raise TypeError(f"no non-default value for {field.name}: {field.type}")


def series_by_name(nav: Any) -> dict[str, Any]:
    """Collect the monitor's data series by name, from every axis of its grid.

    Parameters:
        nav: A constructed ``MonitorNav``.

    Raises:
        None

    Returns:
        dict[str, Any]: ``{name: DataSeries}``.
    """
    return {s.name: s for axis in nav.graph_area.grid.cairo for s in axis.series}


# --- arguments -----------------------------------------------------------------------------------


def test_every_argument_is_parsed_into_its_field_with_the_field_type(make_monitor: MonitorFactory) -> None:
    """Each ``AppletArgs`` field is settable as ``--kebab-name`` and arrives converted to the field's
    type. The field list comes from the dataclass, so a new field is covered automatically."""
    expected = {f.name: non_default(f) for f in FIELDS}
    argv = [token for f in FIELDS for token in (f"--{f.name.replace('_', '-')}", str(expected[f.name]))]

    nav = make_monitor.make(argv)

    for f in FIELDS:
        value = getattr(nav.args, f.name)
        assert value == expected[f.name], f"--{f.name} parsed as {value!r}, expected {expected[f.name]!r}"
        assert value != f.default, f"--{f.name} kept its default"
        assert type(value) is f.type, (
            f"--{f.name} parsed as {type(value).__name__}, expected {getattr(f.type, '__name__', f.type)}"
        )


def test_missing_arguments_take_the_dataclass_defaults(make_monitor: MonitorFactory) -> None:
    """Without arguments (running the monitor by hand) every field keeps its declared default."""
    nav = make_monitor.make([])

    for f in FIELDS:
        assert getattr(nav.args, f.name) == f.default, (
            f"{f.name} is {getattr(nav.args, f.name)!r}, expected {f.default!r}"
        )


def test_an_unparsable_argument_exits_with_usage_error(
    make_monitor: MonitorFactory, capsys: pytest.CaptureFixture
) -> None:
    """A value of the wrong type is a usage error: argparse exits with status 2 naming the argument,
    before any window is shown or stdin is watched."""
    with pytest.raises(SystemExit) as error:
        make_monitor.make(["--x", "abc"])

    assert error.value.code == 2
    assert capsys.readouterr().err.splitlines()[-1] == "monitor.py: error: argument --x: invalid float value: 'abc'"
    assert make_monitor.shown == 0
    assert make_monitor.watches == []


@pytest.mark.parametrize(
    ("xunit", "xlength", "interval", "expected"),
    [
        ("seconds", 90, 2, 90 / 2),
        ("minutes", 90, 2, 90 * 60 / 2),
        ("hours", 3, 2, 3 * 3600 / 2),
        ("seconds", 90, 0.1, 90 / 0.5),
    ],
    ids=["seconds", "minutes", "hours", "interval-clamped-to-0.5"],
)
def test_history_holds_exactly_the_window_length_in_samples(
    make_monitor: MonitorFactory, xunit: str, xlength: float, interval: float, expected: float
) -> None:
    """The graph keeps as many samples as fit in the X-axis length at the refresh interval, with the
    interval never below 0.5 s (the applet's own minimum)."""
    nav = make_monitor.make(["--xunit", xunit, "--xlength", str(xlength), "--interval", str(interval)])

    assert nav.graph_area.max_history == int(expected)


# --- formatters ----------------------------------------------------------------------------------

PCT_PREFIXES = {"gpu": "GPU", "mem": "RAM", "fan": "Fan"}


def test_the_monitor_has_one_series_per_metric(make_monitor: MonitorFactory) -> None:
    """The graph plots exactly the four metrics the applet sends."""
    assert set(series_by_name(make_monitor.make([]))) == {"gpu", "mem", "fan", "temp"}


@pytest.mark.parametrize(("value", "precision"), [(42.4, 1), (0, 0), (100, 0)], ids=["value", "zero", "full"])
def test_percentage_labels_show_the_value_with_the_requested_precision(
    make_monitor: MonitorFactory, value: float, precision: int
) -> None:
    """GPU, RAM and fan labels read ``<prefix>: <value>%``; a 0 is a real reading, not ``N/A``."""
    series = series_by_name(make_monitor.make([]))

    for name, prefix in PCT_PREFIXES.items():
        text = series[name].format({name: value}, precision)
        assert text == f"{prefix}: {value:.{precision}f}%", f"{name} label is {text!r}"
        assert text != f"{prefix}: N/A", f"{name}: a reading of {value} was shown as unavailable"


def test_percentage_labels_show_na_for_unavailable_metrics(make_monitor: MonitorFactory) -> None:
    """An unavailable metric (``None``, e.g. a laptop fan) reads ``N/A``, never ``0%`` and never a crash."""
    series = series_by_name(make_monitor.make([]))

    for name, prefix in PCT_PREFIXES.items():
        for precision in (0, 1):
            text = series[name].format({name: None}, precision)
            assert text == f"{prefix}: N/A", f"{name} label at precision {precision} is {text!r}"
            assert "0" not in text, f"{name}: unavailable shown as a number"


@pytest.mark.parametrize(
    ("unit", "celsius", "expected"),
    [
        ("C", 55, "TMP: 55.0°C"),
        ("F", 55, f"TMP: {55 * 9 / 5 + 32:.1f}°F"),
        ("F", 0, f"TMP: {0 * 9 / 5 + 32:.1f}°F"),
        ("C", None, "TMP: N/A"),
        ("F", None, "TMP: N/A"),
    ],
    ids=["celsius", "fahrenheit", "zero-celsius-in-fahrenheit", "unavailable-celsius", "unavailable-fahrenheit"],
)
def test_temperature_label_converts_to_the_selected_unit(
    make_monitor: MonitorFactory, unit: str, celsius: Any, expected: str
) -> None:
    """The temperature label shows the reading in the selected unit (converted for Fahrenheit, where
    0 °C is 32 °F) and ``N/A`` when unavailable, in either unit."""
    temp = series_by_name(make_monitor.make(["--temp-unit", unit]))["temp"]

    assert temp.format({"temp": celsius}, 1) == expected


# --- construction failures -----------------------------------------------------------------------


def test_construction_wires_stdin_and_shows_the_window(make_monitor: MonitorFactory) -> None:
    """A successful construction watches stdin for data and hang-up, calling ``on_stdin_data``, and
    shows the window once."""
    nav = make_monitor.make([])

    assert len(make_monitor.watches) == 1
    _channel, priority, condition, callback = make_monitor.watches[0]
    assert priority == GLib.PRIORITY_DEFAULT
    assert condition == GLib.IOCondition.IN | GLib.IOCondition.HUP
    assert callback == nav.on_stdin_data
    assert make_monitor.shown == 1


def test_a_ui_file_without_a_series_label_fails_construction(
    make_monitor: MonitorFactory, glade_builder: Any, capsys: pytest.CaptureFixture
) -> None:
    """A broken UI file is reported as ``RuntimeError`` with the cause and printed; the monitor never
    watches stdin nor shows a window."""
    with pytest.raises(RuntimeError) as error:
        make_monitor.make([], builder=BuilderWithout(glade_builder, {"label_fan"}))

    message = "Error parsing arguments: 'NoneType' object has no attribute 'set_name'"
    assert str(error.value) == message
    assert capsys.readouterr().err == f"{message}\n"
    assert make_monitor.watches == []
    assert make_monitor.shown == 0


class NoFilenoStdin(io.StringIO):
    """A stdin replaced by something without a file descriptor (as under a test runner or a pipe-less launch)."""

    def fileno(self) -> int:
        """Fail the way an in-memory stream does.

        Raises:
            io.UnsupportedOperation: Always.

        Returns:
            int: Never returns.
        """
        raise io.UnsupportedOperation("stdin has no file descriptor")


def test_a_stdin_without_file_descriptor_fails_construction(
    make_monitor: MonitorFactory, capsys: pytest.CaptureFixture
) -> None:
    """Data arrives only through stdin, so a stdin that cannot be watched is fatal: ``RuntimeError`` with
    the cause, printed, and no window shown."""
    with pytest.raises(RuntimeError) as error:
        make_monitor.make([], stdin=NoFilenoStdin())

    message = "Error parsing arguments: stdin has no file descriptor"
    assert str(error.value) == message
    assert capsys.readouterr().err == f"{message}\n"
    assert make_monitor.watches == []
    assert make_monitor.shown == 0
