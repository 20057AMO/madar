#!/usr/bin/env python3
import importlib.util
import os
import tempfile
from types import SimpleNamespace
import unittest
from pathlib import Path
from unittest.mock import patch

MODULE_PATH = Path(__file__).with_name("port-manager.py")
SPEC = importlib.util.spec_from_file_location("port_manager", MODULE_PATH)
port_manager = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(port_manager)


class PortManagerCoreTests(unittest.TestCase):
    def test_port_validation_rejects_reserved_and_malformed_values(self):
        for value in (True, "8080", 0, 80, 1023, 4097, 48765, 65536):
            self.assertFalse(port_manager.valid_port(value, 4097))
        self.assertTrue(port_manager.valid_port(8080, 4097))

    def test_env_port_update_preserves_other_lines_and_line_endings(self):
        source = "A=1\r\n# keep\r\nWSD_PORT=3000 # old\r\n"
        self.assertEqual(port_manager.update_env_port(source, 8080), "A=1\r\n# keep\r\nWSD_PORT=8080\r\n")
        self.assertEqual(port_manager.update_env_port("A=1", 8080), "A=1\nWSD_PORT=8080\n")
        with self.assertRaises(ValueError):
            port_manager.update_env_port("WSD_PORT=3000\nWSD_PORT=3001\n", 8080)

    def test_nginx_update_changes_only_the_dashboard_upstream(self):
        source = "proxy_pass http://127.0.0.1:3000;\nproxy_pass http://127.0.0.1:4097;\n"
        self.assertEqual(
            port_manager.replace_nginx_port(source, 3000, 8080),
            "proxy_pass http://127.0.0.1:8080;\nproxy_pass http://127.0.0.1:4097;\n",
        )
        crlf_source = source.replace("\n", "\r\n")
        self.assertEqual(
            port_manager.replace_nginx_port(crlf_source, 3000, 8080),
            crlf_source.replace("127.0.0.1:3000", "127.0.0.1:8080"),
        )
        with self.assertRaises(ValueError):
            port_manager.replace_nginx_port(source, 8081, 8080)
        with self.assertRaises(ValueError):
            port_manager.replace_nginx_port(source + "proxy_pass http://127.0.0.1:3000;\n", 3000, 8080)

    def test_interrupted_recovery_handles_nginx_before_or_after_atomic_update(self):
        original = "proxy_pass http://127.0.0.1:3000;\n"
        changed = port_manager.replace_nginx_port(original, 3000, 8080)
        self.assertEqual(port_manager.restore_nginx_port(original, 3000, 8080), original)
        self.assertEqual(port_manager.restore_nginx_port(changed, 3000, 8080), original)
        with self.assertRaises(ValueError):
            port_manager.restore_nginx_port(
                original + "proxy_pass http://127.0.0.1:8080;\n",
                3000,
                8080,
            )

    def test_failed_service_stop_restores_env_and_nginx(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            env_file = root / ".env"
            nginx_file = root / "madar.conf"
            token_file = root / "token"
            state_file = root / "state.json"
            env_file.write_text("WSD_PORT=3000\n", encoding="utf-8")
            nginx_file.write_text("proxy_pass http://127.0.0.1:3000;\n", encoding="utf-8")
            token_file.write_text("a" * 64, encoding="ascii")
            manager = port_manager.PortManager(
                root,
                env_file,
                token_file,
                state_file,
                "127.0.0.1",
                True,
                nginx_file,
            )
            operation = {
                "id": "a" * 32,
                "status": "queued",
                "stage": "queued",
                "previousPort": 3000,
                "targetPort": 61000,
                "errorCode": None,
                "updatedAt": port_manager.now_text(),
            }
            manager.operations.append(operation)

            def compose(*args):
                return args[0] != "stop"

            manager._compose = compose
            manager._run_command = lambda *_args, **_kwargs: True
            manager._wait_health = lambda _port: True
            manager._start_handoff = lambda _port, _host: None
            with patch.object(port_manager.socket, "socket") as socket_mock, patch.object(port_manager.threading, "Timer"):
                socket_mock.return_value.__enter__.return_value.bind.return_value = None
                manager._run(operation["id"])

            self.assertEqual(port_manager.parse_env(env_file.read_text(encoding="utf-8"))["WSD_PORT"], "3000")
            self.assertEqual(nginx_file.read_text(encoding="utf-8"), "proxy_pass http://127.0.0.1:3000;\n")
            self.assertEqual(manager.status(operation["id"])["status"], "failed")

    def test_tls_change_updates_nginx_recreates_app_and_reports_success(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            env_file = root / ".env"
            nginx_file = root / "madar.conf"
            env_file.write_text("WSD_PORT=3000\n", encoding="utf-8")
            nginx_file.write_text(
                "proxy_pass http://127.0.0.1:3000;\nproxy_pass http://127.0.0.1:4097;\n",
                encoding="utf-8",
            )
            manager = port_manager.PortManager(
                root,
                env_file,
                root / "token",
                root / "state.json",
                "127.0.0.1",
                True,
                nginx_file,
            )
            manager._compose = lambda *_args: True
            manager._run_command = lambda *_args, **_kwargs: True
            manager._wait_health = lambda _port: True
            handoff_bind = []
            manager._start_handoff = lambda _port, host: handoff_bind.append(host)
            manager._stop_handoff = lambda: None
            operation = {
                "id": "b" * 32,
                "status": "queued",
                "stage": "queued",
                "previousPort": 3000,
                "targetPort": 61000,
                "errorCode": None,
                "updatedAt": port_manager.now_text(),
            }
            manager.operations.append(operation)

            with patch.object(port_manager.socket, "socket") as socket_mock, patch.object(port_manager.threading, "Timer"):
                socket_mock.return_value.__enter__.return_value.bind.return_value = None
                manager._run(operation["id"])

            self.assertEqual(manager.status(operation["id"])["status"], "succeeded", manager.status(operation["id"]))
            self.assertEqual(port_manager.parse_env(env_file.read_text(encoding="utf-8"))["WSD_PORT"], "61000")
            self.assertIn("proxy_pass http://127.0.0.1:61000;", nginx_file.read_text(encoding="utf-8"))
            self.assertIn("proxy_pass http://127.0.0.1:4097;", nginx_file.read_text(encoding="utf-8"))
            self.assertEqual(handoff_bind, ["127.0.0.1"])

    def test_direct_change_binds_handoff_to_dashboard_publish_host(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            env_file = root / ".env"
            env_file.write_text(
                "WSD_PORT=3000\nWSD_EMBEDDED_PUBLISH_HOST=0.0.0.0\n",
                encoding="utf-8",
            )
            manager = port_manager.PortManager(
                root,
                env_file,
                root / "token",
                root / "state.json",
                "172.18.0.1",
                False,
                root / "unused-nginx.conf",
            )
            manager._compose = lambda *_args: True
            manager._wait_health = lambda _port: True
            handoff_bind = []
            manager._start_handoff = lambda _port, host: handoff_bind.append(host)
            manager._stop_handoff = lambda: None
            operation = {
                "id": "d" * 32,
                "status": "queued",
                "stage": "queued",
                "previousPort": 3000,
                "targetPort": 61000,
                "errorCode": None,
                "updatedAt": port_manager.now_text(),
            }
            manager.operations.append(operation)

            with patch.object(port_manager.socket, "socket") as socket_mock, patch.object(port_manager.threading, "Timer"):
                socket_mock.return_value.__enter__.return_value.bind.return_value = None
                manager._run(operation["id"])

            self.assertEqual(manager.status(operation["id"])["status"], "succeeded")
            self.assertEqual(handoff_bind, ["0.0.0.0"])

    def test_health_failure_rolls_back_env_and_nginx(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            env_file = root / ".env"
            nginx_file = root / "madar.conf"
            env_file.write_text("WSD_PORT=3000\n", encoding="utf-8")
            original_nginx = "proxy_pass http://127.0.0.1:3000;\n"
            nginx_file.write_text(original_nginx, encoding="utf-8")
            manager = port_manager.PortManager(
                root,
                env_file,
                root / "token",
                root / "state.json",
                "127.0.0.1",
                True,
                nginx_file,
            )
            manager._compose = lambda *_args: True
            manager._run_command = lambda *_args, **_kwargs: True
            manager._start_handoff = lambda _port, _host: None
            manager._stop_handoff = lambda: None
            health_checks = iter((False, True))
            manager._wait_health = lambda _port: next(health_checks)
            operation = {
                "id": "c" * 32,
                "status": "queued",
                "stage": "queued",
                "previousPort": 3000,
                "targetPort": 61000,
                "errorCode": None,
                "updatedAt": port_manager.now_text(),
            }
            manager.operations.append(operation)

            with patch.object(port_manager.socket, "socket") as socket_mock:
                socket_mock.return_value.__enter__.return_value.bind.return_value = None
                manager._run(operation["id"])

            result = manager.status(operation["id"])
            self.assertEqual(result["status"], "failed")
            self.assertEqual(result["errorCode"], "healthcheck_failed", result)
            self.assertEqual(port_manager.parse_env(env_file.read_text(encoding="utf-8"))["WSD_PORT"], "3000")
            self.assertEqual(nginx_file.read_text(encoding="utf-8"), original_nginx)

    def test_env_parser_does_not_evaluate_shell_syntax(self):
        parsed = port_manager.parse_env("WSD_PORT=8080\nOTHER=$(touch /tmp/not-run)\n")
        self.assertEqual(parsed["WSD_PORT"], "8080")
        self.assertEqual(parsed["OTHER"], "$(touch /tmp/not-run)")

    @unittest.skipUnless(os.name == "posix", "POSIX file modes are required")
    def test_configure_restricts_manager_token_and_env_file_permissions(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            env_file = root / ".env"
            token_file = root / "token"
            env_file.write_text("WSD_PORT=3000\n", encoding="utf-8")
            token_file.write_text("a" * 64 + "\n", encoding="ascii")
            os.chmod(env_file, 0o644)
            os.chmod(token_file, 0o644)

            port_manager.configure(SimpleNamespace(env_file=env_file, token_file=token_file))

            self.assertEqual(env_file.stat().st_mode & 0o777, 0o600)
            self.assertEqual(token_file.stat().st_mode & 0o777, 0o600)
            self.assertEqual(port_manager.parse_env(env_file.read_text(encoding="utf-8"))["WSD_PORT_MANAGER_TOKEN"], "a" * 64)


if __name__ == "__main__":
    unittest.main()
