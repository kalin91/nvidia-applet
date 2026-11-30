"""Shared fixtures for the Python test suite of the monitor window (``scripts/``).

The scripts are not a package: ``monitor.py`` does ``from colored_graph import ...``, so the scripts
folder itself must be on ``sys.path``. It is inserted here, before any test module imports them.

``NVIDIA_MONITOR_SCRIPTS_DIR`` overrides that folder. It exists for manual mutation testing (R2):
copy the scripts somewhere, break one line, point the variable at the copy and confirm the suite
turns red — without ever touching the real files.

Every test needs a display: ``colored_graph`` creates a ``Gtk.Box`` at import time. Locally that is
the desktop session; in CI, run the suite under ``xvfb-run``.
"""

import io
import os
import sys
from pathlib import Path
from typing import Any, Iterator, Optional, Sequence

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
APPLET_DIR = REPO_ROOT / "files" / "nvidia-monitor@kalin91"
SCRIPTS_DIR = Path(os.environ.get("NVIDIA_MONITOR_SCRIPTS_DIR", str(APPLET_DIR / "scripts")))
GLADE_FILE = APPLET_DIR / "ui" / "monitor_window.glade"
# Screen the monitor window is placed on in every constructed MonitorNav (see FakeDisplay)
SCREEN_SIZE = (1920, 1080)

sys.path.insert(0, str(SCRIPTS_DIR))

from gi import require_version  # noqa: E402

require_version("Gtk", "3.0")
require_version("Gdk", "3.0")
from gi.repository import GLib, Gdk, Gtk  # type: ignore  # noqa: E402

import colored_graph as cg  # noqa: E402
import monitor as monitor_module  # noqa: E402
from doubles import FakeDisplay, FakeMonitor  # noqa: E402


@pytest.fixture(autouse=True)
def _empty_ctrl_box() -> Iterator[None]:
    """Reset the class-level box that holds every series' visibility toggle, after each test.

    ``DataSeries`` keeps that box as class state, so without this the toggles of one test (and the
    parent the box was packed into) would leak into the next.

    Raises:
        None

    Yields:
        None
    """
    yield
    box = cg.DataSeries.get_ctrl_box()
    for child in box.get_children():
        box.remove(child)
    parent = box.get_parent()
    if parent is not None:
        parent.remove(box)


@pytest.fixture
def glade_builder() -> Gtk.Builder:
    """Load the real monitor window from its glade file.

    Raises:
        None

    Returns:
        Gtk.Builder: A fresh builder per test.
    """
    builder = Gtk.Builder()
    builder.add_from_file(str(GLADE_FILE))
    return builder


class MonitorFactory:
    """Constructs real ``MonitorNav`` instances with the outside world replaced.

    - ``sys.argv`` carries the given arguments, as Cinnamon passes them.
    - ``sys.stdin`` is the read end of a fresh pipe (pytest's own stdin has no file descriptor).
    - The window is never shown: ``show_all`` calls are counted in ``shown``.
    - The stdin watch is not registered on the real main loop: calls are recorded in ``watches``.
    - The screen is ``SCREEN_SIZE``, so window placement is deterministic.
    """

    def __init__(self, monkeypatch: pytest.MonkeyPatch, glade_builder: Gtk.Builder) -> None:
        """Install the replacements.

        Parameters:
            monkeypatch: The per-test monkeypatch fixture.
            glade_builder: The real builder used unless a test passes its own.
        """
        self.monkeypatch = monkeypatch
        self.glade_builder = glade_builder
        self.shown = 0
        self.watches: list[tuple[Any, ...]] = []
        self.pipes: list[int] = []

        def count_show_all(_window: Gtk.Window) -> None:
            """Count the call instead of mapping the window on screen."""
            self.shown += 1

        def record_watch(*args: Any) -> int:
            """Record the watch registration instead of adding it to the main loop."""
            self.watches.append(args)
            return 0

        monkeypatch.setattr(Gtk.Window, "show_all", count_show_all)
        monkeypatch.setattr(GLib, "io_add_watch", record_watch)
        monkeypatch.setattr(Gdk.Display, "get_default", staticmethod(lambda: FakeDisplay(FakeMonitor(*SCREEN_SIZE))))

    def make(self, argv: Sequence[str] = (), builder: Optional[Any] = None, stdin: Optional[Any] = None) -> Any:
        """Construct a ``MonitorNav``.

        Parameters:
            argv: Command-line arguments after the program name.
            builder: Builder to use instead of the real glade one (e.g. ``BuilderWithout``).
            stdin: Object to install as ``sys.stdin``; a fresh pipe by default.

        Raises:
            RuntimeError: Whatever ``MonitorNav`` raises; tests assert on it.

        Returns:
            MonitorNav: The constructed monitor.
        """
        if stdin is None:
            read_fd, write_fd = os.pipe()
            self.pipes += [read_fd, write_fd]
            stdin = io.TextIOWrapper(io.FileIO(read_fd, closefd=False))
        self.monkeypatch.setattr(sys, "argv", ["monitor.py", *argv])
        self.monkeypatch.setattr(sys, "stdin", stdin)
        return monitor_module.MonitorNav(builder or self.glade_builder)

    def close(self) -> None:
        """Close the pipes created for stdin."""
        for fd in self.pipes:
            os.close(fd)


@pytest.fixture
def make_monitor(monkeypatch: pytest.MonkeyPatch, glade_builder: Gtk.Builder) -> Iterator[MonitorFactory]:
    """Provide a ``MonitorFactory`` and close its pipes afterwards.

    Parameters:
        monkeypatch: The per-test monkeypatch fixture.
        glade_builder: The real glade builder.

    Raises:
        None

    Yields:
        MonitorFactory: The factory.
    """
    factory = MonitorFactory(monkeypatch, glade_builder)
    yield factory
    factory.close()
