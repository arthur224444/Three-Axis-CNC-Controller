from __future__ import annotations

from pathlib import Path

from uart_log import append_log_line, format_log_line


def test_format_log_line_strips_crlf_and_prefixes_timestamp() -> None:
    line = format_log_line("boot: UART debug ready\r\n", timestamp="2026-12-19T20:00:00.000000Z")
    assert line == "2026-12-19T20:00:00.000000Z boot: UART debug ready\n"


def test_append_log_line_creates_directory_and_appends(tmp_path: Path) -> None:
    log_path = tmp_path / "logs" / "pico-uart.log"
    append_log_line(log_path, "frame: Xnnnnnnnnn", timestamp="t1")
    append_log_line(log_path, "reply: 1", timestamp="t2")
    assert log_path.read_text(encoding="utf-8") == "t1 frame: Xnnnnnnnnn\nt2 reply: 1\n"
