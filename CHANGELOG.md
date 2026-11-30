# Changelog

## [Unreleased]

### Added

- "Graphics Card" setting to choose which NVIDIA GPU to monitor on multi-GPU systems. It lists the GPUs detected at startup and defaults to the first one reported by `nvidia-smi`.

### Fixed

- On systems with more than one NVIDIA GPU, the output of every GPU was merged into a single corrupted sample. Only the selected (or first) GPU is now read.

- Metrics reported by `nvidia-smi` as unavailable (`[N/A]`, `[Not Supported]`, e.g. fan speed on laptops) no longer break the monitor graph. They are shown as "N/A" in the panel and labels, pie charts fall back to text, and the graph leaves a gap instead of plotting 0.
- `nvidia-smi` is now queried asynchronously, so a slow or hung `nvidia-smi` (e.g. right after resume) no longer freezes the Cinnamon desktop. Only one query runs at a time.
- A failing `nvidia-smi` (non-zero exit) is now reported as an error, notified once per failure streak, instead of being silently parsed as empty data.

## [v1.0.1] - 2026-02-07

### Added

- Modularized graphing logic into new `colored_graph.py` module containing `DataSeries`, `DataCairoAxis`, `DataCairoGrid`, and `DataCanvas`.
- `MonitorNav` class in `monitor.py` to encapsulate application state and logic.
- `AppletArgs` dataclass for cleaner configuration and argument parsing.
- `pyproject.toml` for project metadata and python dependency management.
- Development tools including `mypy`, `pylint`, `flake8`, and `ruff` configuration.
- `dev_utils/setup_stubs.py` utility script for installing GTK stubs.
- Comprehensive type hinting and docstrings for better developer experience.

### Changed

- Refactored `monitor.py` to move drawing logic to `colored_graph.py` and implement an object-oriented architecture.

## [v1.0.0] - 2026-02-04

### Added

First functional implementation
