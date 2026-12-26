from __future__ import annotations

from pathlib import Path

from datetime import datetime, timezone

from cnc_api.uart_log_reader import read_recent_uart_logs
from uart_log import append_log_line, format_log_line


def test_format_log_line_strips_crlf_and_prefixes_timestamp() -> None:
    line = format_log_line("boot: UART debug ready\r\n", timestamp="2026-12-19T20:00:00.000000Z")
    assert line == "2026-12-19T20:00:00.000000Z boot: UART debug ready\n"


def test_append_log_line_creates_directory_and_appends(tmp_path: Path) -> None:
    log_path = tmp_path / "logs" / "pico-uart.log"
    append_log_line(log_path, "frame: Xnnnnnnnnn", timestamp="t1")
    append_log_line(log_path, "reply: 1", timestamp="t2")
    assert log_path.read_text(encoding="utf-8") == "t1 frame: Xnnnnnnnnn\nt2 reply: 1\n"


def test_read_recent_uart_logs_keeps_only_the_requested_window(tmp_path: Path) -> None:
    log_path = tmp_path / "pico-uart.log"
    log_path.write_text(
        "\n".join(
            [
                "2026-12-19T20:00:00.000000Z old line",
                "2026-12-19T20:50:00.000000Z recent line",
                "2026-12-19T20:55:00.000000Z newest line",
                "not-a-timestamped-line",
            ]
        )
        + "\n",
        encoding="utf-8",
    )
    result = read_recent_uart_logs(
        log_path,
        minutes=10,
        now=datetime(2026, 12, 19, 21, 0, tzinfo=timezone.utc),
    )
    assert result.lines == [
        "2026-12-19T20:50:00.000000Z recent line",
        "2026-12-19T20:55:00.000000Z newest line",
    ]
    assert result.line_count == 2
    assert result.truncated is False


def test_read_recent_uart_logs_strips_utf8_bom(tmp_path: Path) -> None:
    log_path = tmp_path / "pico-uart.log"
    log_path.write_text(
        "\ufeff2026-12-19T20:55:00.000000Z bom line\n",
        encoding="utf-8",
    )
    result = read_recent_uart_logs(
        log_path,
        minutes=10,
        now=datetime(2026, 12, 19, 21, 0, tzinfo=timezone.utc),
    )
    assert result.lines == ["2026-12-19T20:55:00.000000Z bom line"]


def test_read_recent_uart_logs_missing_file(tmp_path: Path) -> None:
    result = read_recent_uart_logs(tmp_path / "missing.log", minutes=5)
    assert result.success is True
    assert result.lines == []
    assert "No UART log file" in result.message


def test_read_recent_uart_logs_honours_limit_and_all_lines(tmp_path: Path) -> None:
    log_path = tmp_path / "pico-uart.log"
    stamps = [
        f"2026-12-19T20:{minute:02d}:00.000000Z line {minute}"
        for minute in range(50, 56)
    ]
    log_path.write_text("\n".join(stamps) + "\n", encoding="utf-8")
    now = datetime(2026, 12, 19, 21, 0, tzinfo=timezone.utc)

    limited = read_recent_uart_logs(log_path, minutes=10, limit=2, now=now)
    assert limited.lines == stamps[-2:]
    assert limited.line_count == 2
    assert limited.limit == 2
    assert limited.truncated is True
    assert "newest 2 of 6" in limited.message

    unlimited = read_recent_uart_logs(log_path, minutes=10, limit=0, now=now)
    assert unlimited.lines == stamps
    assert unlimited.line_count == 6
    assert unlimited.limit == 0
    assert unlimited.truncated is False
