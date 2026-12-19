"""Start the Pi 5 UART debug logger systemd service."""

from __future__ import annotations

import shutil
import subprocess

from cnc_api.exceptions import UartLogServiceError
from cnc_api.models import UartLogStartResponse

SYSTEMCTL_TIMEOUT_SECONDS = 15


def _run(command: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command,
        capture_output=True,
        text=True,
        timeout=SYSTEMCTL_TIMEOUT_SECONDS,
        check=False,
    )


def _systemctl(args: list[str]) -> subprocess.CompletedProcess[str]:
    result = _run(["systemctl", *args])
    if result.returncode == 0:
        return result
    sudo = _run(["sudo", "-n", "systemctl", *args])
    if sudo.returncode == 0:
        return sudo
    return result if result.stderr.strip() else sudo


def uart_log_service_is_active(service: str) -> bool:
    if shutil.which("systemctl") is None:
        return False
    result = _run(["systemctl", "is-active", "--quiet", service])
    return result.returncode == 0


def start_uart_log_service(service: str) -> UartLogStartResponse:
    if shutil.which("systemctl") is None:
        raise UartLogServiceError(
            "systemctl is not available. Start the UART logger on the Pi 5."
        )

    if uart_log_service_is_active(service):
        return UartLogStartResponse(
            success=True,
            running=True,
            already_running=True,
            service=service,
            message=f"{service} is already running.",
        )

    started = _systemctl(["start", service])
    if started.returncode != 0:
        detail = (started.stderr or started.stdout).strip() or "systemctl start failed"
        raise UartLogServiceError(
            f"Could not start {service}: {detail}. "
            "Install cnc-uart-log.service and allow the API user to start it."
        )

    if not uart_log_service_is_active(service):
        raise UartLogServiceError(
            f"{service} was started but is not active. "
            "Check journalctl -u cnc-uart-log.service -e"
        )

    return UartLogStartResponse(
        success=True,
        running=True,
        already_running=False,
        service=service,
        message=f"Started {service}. Pico UART lines will append to pi5/logs/pico-uart.log.",
    )
