"""HTTP API tests against the simulated serial backend."""

from __future__ import annotations

from fastapi.testclient import TestClient

from cnc_api.serial_backend import SimulatedSerial

TEST_PASSPHRASE = "test-secret"


def _frames(client: TestClient) -> list[str]:
    backend = client.app.state.controller.backend
    assert isinstance(backend, SimulatedSerial)
    return [frame.decode("ascii") for frame in backend.frames_written]


def test_health_requires_no_auth(client: TestClient) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["serial_open"] is True
    assert body["simulator"] is True
    assert body["status"] == "ok"


def test_commands_catalog_requires_no_auth(client: TestClient) -> None:
    response = client.get("/commands")
    assert response.status_code == 200
    body = response.json()
    characters = {item["character"] for item in body["commands"]}
    assert characters == set("XxYyZzAaBbCcMmSsERn")
    assert body["message_length"] == 10
    assert body["padding"] == "n"


def test_auth_rejected_when_header_missing(client: TestClient) -> None:
    response = client.post("/axis/x/forward")
    assert response.status_code == 401
    body = response.json()
    assert body["success"] is False
    assert body["error"] == "unauthorized"
    assert _frames(client) == []


def test_auth_rejected_when_passphrase_wrong(
    client: TestClient, auth_headers: dict[str, str]
) -> None:
    response = client.post(
        "/axis/x/forward",
        headers={"X-CNC-Passphrase": "nope"},
    )
    assert response.status_code == 401
    assert _frames(client) == []


def test_auth_rejected_when_passphrase_only_in_query(client: TestClient) -> None:
    response = client.post(f"/axis/x/forward?passphrase={TEST_PASSPHRASE}")
    assert response.status_code == 401
    assert _frames(client) == []


def test_auth_accepted_via_header(
    client: TestClient, auth_headers: dict[str, str]
) -> None:
    response = client.post("/axis/x/forward", headers=auth_headers)
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert body["frames_sent"] == ["Xnnnnnnnnn"]
    assert body["commands_executed"] == 1
    assert _frames(client) == ["Xnnnnnnnnn"]


def test_auth_accepted_via_bearer(client: TestClient) -> None:
    response = client.post(
        "/noop",
        headers={"Authorization": f"Bearer {TEST_PASSPHRASE}"},
    )
    assert response.status_code == 200
    assert response.json()["frames_sent"] == ["nnnnnnnnnn"]


def test_single_command_repeat_chunks_into_ten_byte_frames(
    client: TestClient, auth_headers: dict[str, str]
) -> None:
    response = client.post(
        "/axis/x/forward",
        headers=auth_headers,
        json={"repeat": 12},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert body["frames_sent"] == ["XXXXXXXXXX", "XXnnnnnnnn"]
    assert body["commands_executed"] == 12
    assert _frames(client) == ["XXXXXXXXXX", "XXnnnnnnnn"]


def test_batch_long_string_is_chunked_and_padded(
    client: TestClient, auth_headers: dict[str, str]
) -> None:
    commands = "XYzzxxxZZZZZ"
    response = client.post(
        "/commands",
        headers=auth_headers,
        json={"commands": commands},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert body["frames_sent"] == ["XYzzxxxZZZ", "ZZnnnnnnnn"]
    assert body["commands_executed"] == 12
    assert all(len(frame) == 10 for frame in body["frames_sent"])
    assert _frames(client) == body["frames_sent"]


def test_invalid_character_rejected_before_serial(
    client: TestClient, auth_headers: dict[str, str]
) -> None:
    response = client.post(
        "/commands",
        headers=auth_headers,
        json={"commands": "XYQzz"},
    )
    assert response.status_code == 422
    body = response.json()
    assert body["error"] == "invalid_command"
    assert body["character"] == "Q"
    assert body["index"] == 2
    assert "index 2" in body["message"]
    assert _frames(client) == []


def test_emergency_stop_character_is_accepted_in_batch(
    client: TestClient, auth_headers: dict[str, str]
) -> None:
    response = client.post(
        "/commands",
        headers=auth_headers,
        json={"commands": "sE"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert body["frames_sent"] == ["sEnnnnnnnn"]
    assert body["commands_executed"] == 2
    assert _frames(client) == ["sEnnnnnnnn"]


def test_zero_reply_stops_and_reports_failing_frame(
    client: TestClient,
    auth_headers: dict[str, str],
    simulator: SimulatedSerial,
) -> None:
    simulator.queue_reply(b"1")
    simulator.queue_reply(b"0")
    response = client.post(
        "/commands",
        headers=auth_headers,
        json={"commands": "XXXXXXXXXXYYYY"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is False
    assert body["machine_reply"] == "0"
    assert body["failing_frame_index"] == 1
    assert body["commands_executed"] == 10
    assert body["frames_sent"] == ["XXXXXXXXXX", "YYYYnnnnnn"]
    assert _frames(client) == ["XXXXXXXXXX", "YYYYnnnnnn"]


def test_zero_reply_on_first_frame_sends_nothing_further(
    client: TestClient,
    auth_headers: dict[str, str],
    simulator: SimulatedSerial,
) -> None:
    simulator.queue_reply(b"0")
    response = client.post(
        "/commands",
        headers=auth_headers,
        json={"commands": "XYzzxxxZZZZZ"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is False
    assert body["failing_frame_index"] == 0
    assert body["commands_executed"] == 0
    assert body["frames_sent"] == ["XYzzxxxZZZ"]
    assert _frames(client) == ["XYzzxxxZZZ"]


def test_timeout_returns_504_and_flushes_buffer(
    client: TestClient,
    auth_headers: dict[str, str],
    simulator: SimulatedSerial,
) -> None:
    simulator.queue_reply(b"")
    simulator.queue_reply(b"1")
    response = client.post("/axis/y/forward", headers=auth_headers)
    assert response.status_code == 504
    body = response.json()
    assert body["error"] == "serial_timeout"
    assert body["frames_sent"] == ["Ynnnnnnnnn"]
    assert not simulator.reply_queue


def test_serial_unavailable_returns_503(
    client: TestClient, auth_headers: dict[str, str]
) -> None:
    backend = client.app.state.controller.backend
    assert isinstance(backend, SimulatedSerial)
    backend.close()

    original_open = backend.open

    def refuse_open() -> None:
        raise RuntimeError("device gone")

    backend.open = refuse_open  # type: ignore[method-assign]
    try:
        response = client.post("/spindle/off", headers=auth_headers)
    finally:
        backend.open = original_open  # type: ignore[method-assign]

    assert response.status_code == 503
    assert response.json()["error"] == "serial_unavailable"


def test_uart_log_read_requires_auth(client: TestClient) -> None:
    response = client.get("/uart-log?minutes=5")
    assert response.status_code == 401
    assert response.json()["error"] == "unauthorized"


def test_uart_log_read_returns_recent_lines(
    client: TestClient,
    auth_headers: dict[str, str],
    tmp_path,
) -> None:
    from datetime import datetime, timedelta, timezone

    log_path = tmp_path / "pico-uart.log"
    now = datetime.now(timezone.utc)
    old = (now - timedelta(minutes=30)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    recent = (now - timedelta(minutes=2)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    log_path.write_text(f"{old} old\n{recent} recent\n", encoding="utf-8")
    client.app.state.settings.uart_log_path = log_path

    response = client.get("/uart-log?minutes=10", headers=auth_headers)
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert body["minutes"] == 10
    assert body["limit"] == 2000
    assert body["lines"] == [f"{recent} recent"]


def test_uart_log_read_honours_limit_query(
    client: TestClient,
    auth_headers: dict[str, str],
    tmp_path,
) -> None:
    from datetime import datetime, timedelta, timezone

    log_path = tmp_path / "pico-uart.log"
    now = datetime.now(timezone.utc)
    lines = [
        f"{(now - timedelta(minutes=3 - index)).strftime('%Y-%m-%dT%H:%M:%S.%fZ')} line {index}"
        for index in range(3)
    ]
    log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    client.app.state.settings.uart_log_path = log_path

    limited = client.get("/uart-log?minutes=10&limit=1", headers=auth_headers)
    assert limited.status_code == 200
    limited_body = limited.json()
    assert limited_body["limit"] == 1
    assert limited_body["truncated"] is True
    assert limited_body["lines"] == [lines[-1]]

    unlimited = client.get("/uart-log?minutes=10&limit=0", headers=auth_headers)
    assert unlimited.status_code == 200
    unlimited_body = unlimited.json()
    assert unlimited_body["limit"] == 0
    assert unlimited_body["truncated"] is False
    assert unlimited_body["lines"] == lines


def test_uart_log_start_requires_auth(client: TestClient) -> None:
    response = client.post("/uart-log/start")
    assert response.status_code == 401
    assert response.json()["error"] == "unauthorized"


def test_uart_log_start_reports_service_result(
    client: TestClient,
    auth_headers: dict[str, str],
    monkeypatch,
) -> None:
    from cnc_api.models import UartLogStartResponse

    def fake_start(service: str) -> UartLogStartResponse:
        assert service == "cnc-uart-log.service"
        return UartLogStartResponse(
            success=True,
            running=True,
            already_running=False,
            service=service,
            message="Started cnc-uart-log.service.",
        )

    monkeypatch.setattr("cnc_api.routes.start_uart_log_service", fake_start)
    response = client.post("/uart-log/start", headers=auth_headers)
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert body["running"] is True
    assert body["already_running"] is False
    assert body["service"] == "cnc-uart-log.service"


def test_uart_log_start_failure_returns_503(
    client: TestClient,
    auth_headers: dict[str, str],
    monkeypatch,
) -> None:
    from cnc_api.exceptions import UartLogServiceError

    def fake_start(_service: str) -> None:
        raise UartLogServiceError("Could not start cnc-uart-log.service")

    monkeypatch.setattr("cnc_api.routes.start_uart_log_service", fake_start)
    response = client.post("/uart-log/start", headers=auth_headers)
    assert response.status_code == 503
    body = response.json()
    assert body["success"] is False
    assert body["error"] == "uart_log_unavailable"


def test_forced_and_spindle_paths_map_to_protocol_characters(
    client: TestClient, auth_headers: dict[str, str]
) -> None:
    expected = [
        ("/axis/x/forward/forced", "A"),
        ("/axis/x/backward/forced", "a"),
        ("/axis/y/forward/forced", "B"),
        ("/axis/z/backward/forced", "c"),
        ("/spindle/on", "S"),
        ("/emergency-stop", "E"),
        ("/emergency-stop/reset", "R"),
        ("/motion/enable", "M"),
        ("/motion/disable", "m"),
    ]
    for path, character in expected:
        client.app.state.controller.backend.frames_written.clear()
        response = client.post(path, headers=auth_headers)
        assert response.status_code == 200, path
        padded = character.ljust(10, "n")
        assert response.json()["frames_sent"] == [padded]
        assert _frames(client) == [padded]
