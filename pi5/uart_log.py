"""Read Pico 2 W UART debug lines and append timestamped records to a text file.

USB CDC remains the CNC command channel. This reader uses the Pi 5 GPIO UART
(/dev/ttyAMA0 by default) and does not talk to the FastAPI service.
"""

from __future__ import annotations

import argparse
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import serial

DEFAULT_PORT = "/dev/ttyAMA0"
DEFAULT_BAUD = 115200
PI5_DIR = Path(__file__).resolve().parent
DEFAULT_LOG_PATH = PI5_DIR / "logs" / "pico-uart.log"


def utc_timestamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def format_log_line(message: str, timestamp: str | None = None) -> str:
    text = message.rstrip("\r\n")
    stamp = timestamp if timestamp is not None else utc_timestamp()
    return f"{stamp} {text}\n"


def append_log_line(log_path: Path, message: str, timestamp: str | None = None) -> str:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    line = format_log_line(message, timestamp=timestamp)
    with log_path.open("a", encoding="utf-8") as handle:
        handle.write(line)
        handle.flush()
    return line


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Log Pico UART debug messages to a text file."
    )
    parser.add_argument("--port", default=DEFAULT_PORT, help="UART device path")
    parser.add_argument("--baud", type=int, default=DEFAULT_BAUD, help="UART baud rate")
    parser.add_argument(
        "--log",
        type=Path,
        default=DEFAULT_LOG_PATH,
        help="Text file that receives timestamped Pico debug lines",
    )
    return parser.parse_args(argv)


def follow_uart(port: str, baud: int, log_path: Path) -> None:
    leftover = ""
    while True:
        try:
            with serial.Serial(port=port, baudrate=baud, timeout=1) as uart:
                print(f"Logging {port} at {baud} baud to {log_path}", flush=True)
                while True:
                    chunk = uart.read(uart.in_waiting or 1)
                    if not chunk:
                        continue
                    leftover += chunk.decode("utf-8", errors="replace")
                    while "\n" in leftover:
                        raw_line, leftover = leftover.split("\n", 1)
                        append_log_line(log_path, raw_line)
        except serial.SerialException as exc:
            print(f"UART {port} unavailable: {exc}; retrying in 2s", flush=True)
            time.sleep(2)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        follow_uart(args.port, args.baud, args.log)
    except KeyboardInterrupt:
        print("UART logger stopped", flush=True)
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
