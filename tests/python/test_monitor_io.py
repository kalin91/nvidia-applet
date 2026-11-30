"""Tests for the stdin protocol of the monitor: ``on_stdin_data`` (reading) and ``process_data`` (dispatch).

The applet writes one JSON object per line: a sample (``{"ts", "gpu", "mem", "temp", "fan"}``) or a
command (``{"command": "present"}``). A hang-up means the applet is gone and the monitor must quit.
"""

import os
from typing import Any, Iterator

import pytest
from gi.repository import GLib, Gtk  # type: ignore

from doubles import FakeIOSource, RecordingCanvas, RecordingWindow, monitor_nav_of


@pytest.fixture
def quits(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Count ``Gtk.main_quit`` calls instead of quitting.

    Parameters:
        monkeypatch: The per-test monkeypatch fixture.

    Raises:
        None

    Returns:
        list[int]: One entry per quit.
    """
    calls: list[int] = []
    monkeypatch.setattr(Gtk, "main_quit", lambda: calls.append(1))
    return calls


@pytest.fixture
def pipe_channel() -> Iterator[tuple[Any, int]]:
    """A real ``GLib.IOChannel`` on the read end of a pipe, with the write end to feed it.

    Raises:
        None

    Yields:
        tuple: ``(channel, write_fd)``.
    """
    read_fd, write_fd = os.pipe()
    channel = GLib.IOChannel.unix_new(read_fd)
    yield channel, write_fd
    os.close(read_fd)
    os.close(write_fd)


def nav_recording_lines() -> tuple[Any, list[str]]:
    """Build a monitor whose ``process_data`` only records the lines it receives.

    Raises:
        None

    Returns:
        tuple: ``(monitor, received lines)``.
    """
    nav = monitor_nav_of()
    received: list[str] = []
    setattr(nav, "process_data", received.append)
    return nav, received


# --- on_stdin_data -------------------------------------------------------------------------------


def test_a_line_on_stdin_is_processed_and_the_watch_continues(pipe_channel: tuple[Any, int], quits: list[int]) -> None:
    """A complete line is handed to ``process_data`` as read (newline included) and the watch stays on."""
    channel, write_fd = pipe_channel
    nav, received = nav_recording_lines()
    os.write(write_fd, b'{"gpu": 7}\n')

    assert nav.on_stdin_data(channel, GLib.IOCondition.IN) is True
    assert received == ['{"gpu": 7}\n']
    assert quits == []


@pytest.mark.parametrize(
    "condition",
    [GLib.IOCondition.HUP, GLib.IOCondition.IN | GLib.IOCondition.HUP],
    ids=["hup", "hup-with-pending-data"],
)
def test_a_hang_up_quits_without_reading(
    condition: GLib.IOCondition, pipe_channel: tuple[Any, int], quits: list[int], capsys: pytest.CaptureFixture
) -> None:
    """When the applet closes the pipe the monitor quits once and stops the watch, even if data is
    pending: that data is not processed."""
    channel, write_fd = pipe_channel
    nav, received = nav_recording_lines()
    os.write(write_fd, b'{"gpu": 7}\n')

    assert nav.on_stdin_data(channel, condition) is False
    assert quits == [1]
    assert received == []
    assert capsys.readouterr().err == "Parent closed pipe, exiting...\n"


@pytest.mark.parametrize(
    "result",
    [(GLib.IOStatus.EOF, "", 0, 0), (GLib.IOStatus.NORMAL, "", 0, 0), (GLib.IOStatus.AGAIN, '{"gpu": 1}\n', 11, 10)],
    ids=["eof", "empty-line", "not-normal-status"],
)
def test_reads_without_a_complete_line_are_skipped(result: tuple, quits: list[int]) -> None:
    """Only a ``NORMAL`` read with a non-empty line is processed; anything else is skipped and the
    watch stays on."""
    nav, received = nav_recording_lines()

    assert nav.on_stdin_data(FakeIOSource(result), GLib.IOCondition.IN) is True
    assert received == []
    assert quits == []


def test_a_three_field_read_result_is_supported(quits: list[int]) -> None:
    """Older PyGObject returns ``(status, line, terminator)``; the line is still processed."""
    nav, received = nav_recording_lines()

    assert nav.on_stdin_data(FakeIOSource((GLib.IOStatus.NORMAL, '{"gpu": 3}\n', 10)), GLib.IOCondition.IN) is True
    assert received == ['{"gpu": 3}\n']


def test_a_read_error_stops_the_watch_without_quitting(quits: list[int], capsys: pytest.CaptureFixture) -> None:
    """A failing read is printed and stops the watch (returns False), but does not quit the window
    and processes nothing."""
    nav, received = nav_recording_lines()

    assert nav.on_stdin_data(FakeIOSource(error=OSError("pipe broken")), GLib.IOCondition.IN) is False
    assert capsys.readouterr().err == "Error reading stdin: pipe broken\n"
    assert received == []
    assert quits == []


# --- process_data --------------------------------------------------------------------------------


def test_a_sample_is_drawn_and_the_window_is_not_raised() -> None:
    """A sample line is decoded and drawn as is; samples never bring the window to the front."""
    window, canvas = RecordingWindow(), RecordingCanvas()
    nav = monitor_nav_of(window=window, graph_area=canvas)

    nav.process_data('{"ts": "2026/11/30_13:36:57.558", "gpu": 42, "mem": 7.5, "temp": 55, "fan": null}\n')

    assert canvas.samples == [{"ts": "2026/11/30_13:36:57.558", "gpu": 42, "mem": 7.5, "temp": 55, "fan": None}]
    assert window.presents == 0


def test_the_present_command_raises_the_window_and_draws_nothing() -> None:
    """``{"command": "present"}`` (the applet's "open monitor" while it is already open) brings the
    window to the front and is not treated as a sample."""
    window, canvas = RecordingWindow(), RecordingCanvas()
    nav = monitor_nav_of(window=window, graph_area=canvas)

    nav.process_data('{"command": "present"}\n')

    assert window.presents == 1
    assert canvas.samples == []


def test_an_unknown_command_is_ignored() -> None:
    """A command the monitor does not know neither raises the window nor reaches the graph."""
    window, canvas = RecordingWindow(), RecordingCanvas()
    nav = monitor_nav_of(window=window, graph_area=canvas)

    nav.process_data('{"command": "explode", "gpu": 1}\n')

    assert window.presents == 0
    assert canvas.samples == []


def test_a_partial_json_line_is_ignored_silently(capsys: pytest.CaptureFixture) -> None:
    """A truncated line (the pipe can split a write) is dropped without output or effect."""
    window, canvas = RecordingWindow(), RecordingCanvas()
    nav = monitor_nav_of(window=window, graph_area=canvas)

    nav.process_data('{"gpu": 4')

    assert canvas.samples == []
    assert window.presents == 0
    assert capsys.readouterr().err == ""


def test_valid_json_that_is_not_an_object_is_reported_and_dropped(capsys: pytest.CaptureFixture) -> None:
    """A JSON value that is not an object cannot be a sample: it is reported on stderr and dropped,
    without raising into the GTK main loop."""
    window, canvas = RecordingWindow(), RecordingCanvas()
    nav = monitor_nav_of(window=window, graph_area=canvas)

    nav.process_data("42\n")

    assert capsys.readouterr().err == "Error processing data: argument of type 'int' is not iterable\n"
    assert canvas.samples == []
    assert window.presents == 0


def test_a_drawing_failure_is_reported_without_raising(capsys: pytest.CaptureFixture) -> None:
    """If drawing a sample fails, the error is printed and swallowed so one bad sample does not stop
    the monitor; the window is not touched."""
    window, canvas = RecordingWindow(), RecordingCanvas(error=ValueError("boom"))
    nav = monitor_nav_of(window=window, graph_area=canvas)

    nav.process_data('{"gpu": 1}\n')

    assert capsys.readouterr().err == "Error processing data: boom\n"
    assert window.presents == 0


def test_closing_the_window_quits_and_stops_the_default_destroy(quits: list[int]) -> None:
    """Closing the window quits the main loop and returns True, so GTK does not also destroy it."""
    assert monitor_nav_of().on_delete_event(None, None) is True
    assert quits == [1]
