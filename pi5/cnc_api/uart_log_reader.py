"""Read recent timestamped Pico UART debug lines from the log file."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

from cnc_api.models import UartLogReadResponse

DEFAULT_RETURNED_LINES = 2000
MAX_RETURNED_LINES = 100_000


def _parse_line_timestamp(line: str) -> datetime | None:
    stamp, separator, _rest = line.partition(" ")
    if separator == "":
        return None
    try:
        parsed = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def read_recent_uart_logs(
    log_path: Path,
    minutes: int,
    *,
    limit: int = DEFAULT_RETURNED_LINES,
    now: datetime | None = None,
) -> UartLogReadResponse:
    current = now if now is not None else datetime.now(timezone.utc)
    cutoff = current - timedelta(minutes=minutes)

    if not log_path.is_file():
        return UartLogReadResponse(
            success=True,
            minutes=minutes,
            limit=limit,
            line_count=0,
            truncated=False,
            path=str(log_path),
            lines=[],
            message=f"No UART log file yet at {log_path}.",
        )

    matched: list[str] = []
    for raw_line in log_path.read_text(encoding="utf-8-sig", errors="replace").splitlines():
        timestamp = _parse_line_timestamp(raw_line)
        if timestamp is None:
            continue
        if timestamp >= cutoff:
            matched.append(raw_line)

    unlimited = limit == 0
    truncated = (not unlimited) and len(matched) > limit
    lines = matched if unlimited or not truncated else matched[-limit:]
    if len(lines) == 0:
        message = f"No UART log lines in the last {minutes} minute(s)."
    elif truncated:
        message = (
            f"Showing the newest {len(lines)} of {len(matched)} UART log line(s) "
            f"from the last {minutes} minute(s)."
        )
    else:
        message = f"{len(lines)} UART log line(s) from the last {minutes} minute(s)."

    return UartLogReadResponse(
        success=True,
        minutes=minutes,
        limit=limit,
        line_count=len(lines),
        truncated=truncated,
        path=str(log_path),
        lines=lines,
        message=message,
    )
