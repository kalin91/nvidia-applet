#!/usr/bin/env python3
"""
Deterministic fake nvidia-smi for the JS test suite.

Answers --query-gpu with the GPUs in gpus.json (fields in the requested order, --id by uuid or
index) and is driven by environment variables, which each test sets for itself:

  FAKE_SMI_LOG          Append this call's argv (one JSON array per line) to this file.
  FAKE_SMI_DELAY        Seconds to sleep before answering (slow or hung nvidia-smi).
  FAKE_SMI_FAIL=1       Fail like a driver that is not loaded (exit 9).
  FAKE_SMI_FAIL_STREAM  Where failure messages go: "stdout" (default, as the real nvidia-smi
                        does) or "stderr".
  FAKE_SMI_PREFIX       Line printed before the GPU rows (e.g. an infoROM warning).
  FAKE_SMI_NO_DATA=1    Exit 0 right after the prefix, without any GPU row.
"""

import json
import os
import sys
import time

FIXTURE = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "gpus.json"), encoding="utf-8"))


def fail(message: str, code: int) -> None:
    stream = sys.stderr if os.environ.get("FAKE_SMI_FAIL_STREAM") == "stderr" else sys.stdout
    print(message, file=stream)
    sys.exit(code)


def main() -> None:
    if os.environ.get("FAKE_SMI_LOG"):
        with open(os.environ["FAKE_SMI_LOG"], "a", encoding="utf-8") as log:
            log.write(json.dumps(sys.argv[1:]) + "\n")
    time.sleep(float(os.environ.get("FAKE_SMI_DELAY", "0")))
    if os.environ.get("FAKE_SMI_FAIL"):
        fail(FIXTURE["driverError"], 9)

    if os.environ.get("FAKE_SMI_PREFIX"):
        print(os.environ["FAKE_SMI_PREFIX"])
    if os.environ.get("FAKE_SMI_NO_DATA"):
        sys.exit(0)

    args = dict(a.split("=", 1) for a in sys.argv[1:] if "=" in a)
    fields = args["--query-gpu"].split(",")
    gpus = FIXTURE["gpus"]
    if "--id" in args:
        gpus = [g for g in gpus if args["--id"] in (g["uuid"], g["index"])]
        if not gpus:
            fail(FIXTURE["noDevicesError"], 6)
    for gpu in gpus:
        print(", ".join(gpu.get(f, "[N/A]") for f in fields))


if __name__ == "__main__":
    main()
