"""A uid the operating system has no name for, and a failed connect that says why.

A container may run under any uid (TrueNAS apps, Kubernetes ``runAsUser``, OpenShift, ``user:`` in a compose file).
Such a uid has no passwd entry and usually no ``LOGNAME`` either. asyncssh asks for the local user name before it
opens a socket, so without one no connection ever left the process, and the log called every target unreachable.
"""

from __future__ import annotations

import getpass
import logging
import os
import socket
from collections.abc import Iterator
from pathlib import Path

import asyncssh
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import ssh
from tests.conftest import PASSWORD as ACCOUNT_PASSWORD
from tests.conftest import UI
from tests.helpers_sshd import PASSWORD, USER, Sshd, connect_ws, open_session, receive_json, running_sshd

NAME_VARIABLES = ("LOGNAME", "USER", "LNAME", "USERNAME")


@pytest.fixture(name="sshd")
def _sshd(tmp_path: Path) -> Iterator[Sshd]:
    with running_sshd(tmp_path / "sftp-root") as server:
        yield server


@pytest.fixture(name="nameless")
def _nameless(monkeypatch: pytest.MonkeyPatch) -> None:
    """The process as a container with an unmapped uid sees it: no name in the environment, none in passwd."""
    for name in NAME_VARIABLES:
        # Set first: that way the variable is put back as it was, even after the code under test has set it.
        monkeypatch.setenv(name, "placeholder")
        monkeypatch.delenv(name)
    try:
        import pwd
    except ImportError:  # Windows has no passwd; without the variables there is no name there either.
        return

    def unknown(uid: int) -> None:
        raise KeyError(f"getpwuid(): uid not found: {uid}")

    monkeypatch.setattr(pwd, "getpwuid", unknown)


def test_a_uid_without_a_name_gets_one(nameless: None) -> None:
    with pytest.raises(OSError):
        getpass.getuser()
    ssh.ensure_local_username()
    assert getpass.getuser() == ssh.LOCAL_USER_FALLBACK


def test_a_name_that_is_there_stays(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in NAME_VARIABLES:
        monkeypatch.setenv(name, "somebody")
    ssh.ensure_local_username()
    assert [os.environ[name] for name in NAME_VARIABLES] == ["somebody"] * len(NAME_VARIABLES)


def test_a_session_opens_under_a_uid_without_a_name(sshd: Sshd, nameless: None) -> None:
    # The app is started here, after the name is gone, as a container starts: the name is settled at start.
    with TestClient(app, base_url="http://testserver") as client:
        setup = client.post("/api/setup", json={"name": "admin", "password": ACCOUNT_PASSWORD}, headers=UI)
        assert setup.status_code == 200, setup.text
        with connect_ws(client, host="127.0.0.1", port=sshd.port, user=USER) as ws:
            need = open_session(ws)
            assert need["type"] == "need" and need["what"] == "password", need
            ws.send_json({"type": "password", "value": PASSWORD, "store": False})
            opened = receive_json(ws)
            assert opened["state"] == "open" and opened["via"] == "password", opened
            ws.send_bytes(b"exit\n")
            receive_json(ws)
        record = client.get("/api/sessions/history").json()[0]
    assert record["end"] == "normal", record


def test_a_refused_port_names_its_cause_in_the_log(
    client: TestClient, operator: dict, caplog: pytest.LogCaptureFixture
) -> None:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    with caplog.at_level(logging.INFO), connect_ws(client, host="127.0.0.1", port=port, user=USER) as ws:
        assert receive_json(ws)["state"] == "connecting"
        failed = receive_json(ws)
    assert failed["state"] == "failed" and failed["detail"] == "unreachable", failed
    line = f"Connect failed account=admin target={USER}@127.0.0.1:{port} detail=unreachable"
    assert f"{line} cause=ConnectionRefusedError errno=" in caplog.text
    # The class and the number, never the text: that is in the language of the operating system.
    assert "refused" not in caplog.text.replace("ConnectionRefusedError", "").lower()


@pytest.mark.parametrize(
    ("error", "cause"),
    [
        (ConnectionRefusedError(111, "Connection refused"), "ConnectionRefusedError errno=111"),
        (socket.gaierror(-2, "Name or service not known"), "gaierror errno=-2"),
        (OSError("No username set in the environment"), "OSError"),
        (TimeoutError(), "TimeoutError"),
        (asyncssh.DisconnectError(2, "text the server sent"), "DisconnectError"),
        (ValueError("anything"), "ValueError"),
    ],
)
def test_the_cause_is_a_class_and_a_number(error: BaseException, cause: str) -> None:
    assert ssh._cause(error) == cause
