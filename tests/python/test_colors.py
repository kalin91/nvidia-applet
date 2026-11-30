"""Tests for color parsing (``ColoredGraph._hex_to_rgb``) and its Pango form (``parse_to_pango_hex``).

Every color the monitor draws comes from a settings string (``#rrggbb``, ``rgba(...)``) parsed by
``_hex_to_rgb``; the labels must show the exact same color, so the Pango form must round-trip.
"""

import pytest

import colored_graph as cg
from doubles import series_of

MAGENTA = (1.0, 0.0, 1.0, 1.0)  # parse error
WHITE = (1.0, 1.0, 1.0, 1.0)  # unrecognized format


def color_of(color: str) -> tuple:
    """Parse ``color`` the way every graph element does (a grid is the simplest one to build).

    Parameters:
        color: The settings color string.

    Raises:
        None

    Returns:
        tuple: The parsed RGBA tuple.
    """
    return cg.DataCairoGrid("grid", color, set()).color


@pytest.mark.parametrize(
    ("color", "expected"),
    [
        ("#ff8000", (1.0, 128 / 255, 0.0, 1.0)),
        ("#f80", (1.0, 0x88 / 255, 0.0, 1.0)),
        ("#ff800080", (1.0, 128 / 255, 0.0, 128 / 255)),
        ("'#ff8000'", (1.0, 128 / 255, 0.0, 1.0)),
        (" rgb(255, 128, 0) ", (1.0, 128 / 255, 0.0, 1.0)),
        ("rgba(255,128,0,0.5)", (1.0, 128 / 255, 0.0, 0.5)),
        ("rgb(0.5, 0.25, 0)", (0.5, 0.25, 0.0, 1.0)),
    ],
    ids=["hex6", "hex3", "hex8-alpha", "quoted", "rgb-0-255", "rgba-0-255", "rgb-0-1"],
)
def test_supported_color_formats_parse_to_the_same_rgba(
    color: str, expected: tuple, capsys: pytest.CaptureFixture
) -> None:
    """Hex (3, 6 or 8 digits, optionally quoted) and rgb()/rgba() in 0-255 or 0-1 ranges all parse
    to the RGBA the string describes, without falling back to the white or magenta defaults."""
    parsed = color_of(color)

    assert parsed == pytest.approx(expected), f"{color!r} parsed as {parsed}"
    assert parsed not in (WHITE, MAGENTA) or expected in (WHITE, MAGENTA), f"{color!r} fell back to a default"
    assert capsys.readouterr().err == ""


@pytest.mark.parametrize("color", ["blue", "#12", "rgb(1, 2)", ""], ids=["name", "short-hex", "two-channels", "empty"])
def test_unrecognized_colors_fall_back_to_white_silently(color: str, capsys: pytest.CaptureFixture) -> None:
    """A string in no supported format is not an error: it falls back to white, not to the error
    magenta, and nothing is printed."""
    assert color_of(color) == WHITE, f"{color!r} did not fall back to white"
    assert color_of(color) != MAGENTA
    assert capsys.readouterr().err == ""


@pytest.mark.parametrize(
    ("color", "error"),
    [
        ("#zzzzzz", "invalid literal for int() with base 16: 'zz'"),
        ("rgb(a, b, c)", "could not convert string to float: 'a'"),
    ],
    ids=["bad-hex-digits", "bad-rgb-number"],
)
def test_malformed_colors_become_magenta_and_report_why(color: str, error: str, capsys: pytest.CaptureFixture) -> None:
    """A string in a supported format with unparsable numbers is not raised: it becomes the error
    magenta (never white) and the parse error is printed to stderr with the offending string."""
    assert color_of(color) == MAGENTA, f"{color!r} did not become magenta"
    assert color_of(color) != WHITE
    err_lines = capsys.readouterr().err.splitlines()
    assert err_lines == [f"Error parsing color '{color}': {error}"] * 2


def test_pango_hex_round_trips_every_channel_value() -> None:
    """The label color (Pango ``#rrggbbaa``) is exactly the parsed line color, for every 0-255 value
    of every channel, so a label never shows a color one step off its line."""
    series = series_of()
    for value in range(256):
        for channel in range(3):
            rgb = ["00", "00", "00"]
            rgb[channel] = f"{value:02x}"
            hex_color = "#" + "".join(rgb)
            pango = series.parse_to_pango_hex(cg.DataCairoGrid("g", hex_color, set()).color)
            assert pango == f"{hex_color}ff", f"{hex_color} became {pango} in the label"


def test_pango_hex_keeps_alpha() -> None:
    """The alpha channel is carried into the Pango color, not forced to opaque."""
    series = series_of()
    assert series.parse_to_pango_hex(color_of("#10203040")) == "#10203040"
