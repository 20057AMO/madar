#!/usr/bin/env python3
import argparse
import json
import os
import re
import secrets
import shutil
import socket
import stat
import subprocess
import tempfile
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

MANAGER_PORT = 48765
PORT_MIN = 1024
PORT_MAX = 65535
OPERATION_ID = re.compile(r"^[a-f0-9]{32}$")
ERROR_CODES = {
    "port_in_use",
    "stale_port",
    "compose_failed",
    "healthcheck_failed",
    "nginx_config_invalid",
    "nginx_reload_failed",
    "handoff_unavailable",
    "manager_interrupted",
    "rollback_failed",
}


def valid_port(value, embedded_port):
    if isinstance(value, bool) or not isinstance(value, int):
        return False
    return PORT_MIN <= value <= PORT_MAX and value not in (embedded_port, MANAGER_PORT)


def parse_env(text):
    values = {}
    for line in text.splitlines():
        match = re.match(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$", line)
        if not match:
            continue
        value = match.group(2).split("#", 1)[0].strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        values[match.group(1)] = value
    return values


def update_env_port(text, port):
    lines = text.splitlines(keepends=True)
    newline = "\r\n" if "\r\n" in text else "\n"
    matches = [
        index for index, line in enumerate(lines)
        if re.match(r"^\s*(?:export\s+)?WSD_PORT\s*=", line)
    ]
    if len(matches) > 1:
        raise ValueError("duplicate WSD_PORT assignments")
    replacement = f"WSD_PORT={port}"
    if matches:
        index = matches[0]
        ending = "\r\n" if lines[index].endswith("\r\n") else "\n" if lines[index].endswith("\n") else ""
        lines[index] = replacement + ending
    else:
        if lines and not lines[-1].endswith(("\n", "\r")):
            lines[-1] += newline
        lines.append(replacement + newline)
    return "".join(lines)


def replace_nginx_port(text, previous_port, target_port):
    pattern = re.compile(
        rf"(?m)^([ \t]*proxy_pass[ \t]+http://127\.0\.0\.1:){previous_port}(;[ \t]*)(\r?)$"
    )
    updated, count = pattern.subn(rf"\g<1>{target_port}\g<2>\g<3>", text)
    if count != 1:
        raise ValueError("expected exactly one dashboard upstream")
    return updated


def restore_nginx_port(text, previous_port, target_port):
    def count_port(port):
        pattern = re.compile(
            rf"(?m)^[ \t]*proxy_pass[ \t]+http://127\.0\.0\.1:{port};[ \t]*\r?$"
        )
        return len(pattern.findall(text))

    previous_count = count_port(previous_port)
    target_count = count_port(target_port)
    if previous_count == 1 and target_count == 0:
        return text
    if previous_count == 0 and target_count == 1:
        return replace_nginx_port(text, target_port, previous_port)
    raise ValueError("unexpected dashboard upstream state")


def read_regular_file(path):
    path = Path(path)
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("expected a regular file")
    return path.read_bytes(), stat.S_IMODE(info.st_mode)


def atomic_write(path, data, mode):
    path = Path(path)
    fd, temp_path = tempfile.mkstemp(prefix=".madar-port-", dir=str(path.parent))
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, "wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temp_path, path)
    finally:
        try:
            os.unlink(temp_path)
        except FileNotFoundError:
            pass


def now_text():
    return datetime.now(timezone.utc).isoformat()


class PortManager:
    def __init__(self, install_dir, env_file, token_file, state_file, bind_host, tls, nginx_conf):
        self.install_dir = Path(install_dir)
        self.env_file = Path(env_file)
        self.token_file = Path(token_file)
        self.state_file = Path(state_file)
        self.bind_host = bind_host
        self.tls = tls
        self.nginx_conf = Path(nginx_conf)
        self.lock = threading.RLock()
        self.operations = self._load_state()
        self.handoff = None
        self.handoff_timer = None

    def _load_state(self):
        try:
            raw, _ = read_regular_file(self.state_file)
            value = json.loads(raw.decode("utf-8"))
            operations = value.get("operations", [])
            if isinstance(operations, list):
                return [item for item in operations if isinstance(item, dict)][-10:]
        except (OSError, ValueError, UnicodeError, json.JSONDecodeError):
            pass
        return []

    def _save_state(self):
        self.state_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        atomic_write(
            self.state_file,
            json.dumps({"operations": self.operations[-10:]}, separators=(",", ":")).encode(),
            0o600,
        )

    def _public_operation(self, operation):
        return {
            "id": operation["id"],
            "status": operation["status"],
            "stage": operation["stage"],
            "previousPort": operation["previousPort"],
            "targetPort": operation["targetPort"],
            "errorCode": operation.get("errorCode"),
            "updatedAt": operation["updatedAt"],
        }

    def _find(self, operation_id):
        for operation in reversed(self.operations):
            if operation.get("id") == operation_id:
                return operation
        return None

    def status(self, operation_id):
        with self.lock:
            operation = self._find(operation_id)
            return self._public_operation(operation) if operation else None

    def latest(self):
        with self.lock:
            return self._public_operation(self.operations[-1]) if self.operations else None

    def start(self, target_port, expected_port):
        with self.lock:
            if any(operation.get("status") in ("queued", "running", "rolling_back") for operation in self.operations):
                raise RuntimeError("operation_in_progress")
            env_data, _ = read_regular_file(self.env_file)
            values = parse_env(env_data.decode("utf-8"))
            current = int(values.get("WSD_PORT", "3000") or "3000")
            embedded = int(values.get("WSD_EMBED_PROXY_PORT", "4097") or "4097")
            if not valid_port(target_port, embedded) or not valid_port(expected_port, embedded):
                raise ValueError("invalid_port")
            if current != expected_port:
                raise RuntimeError("stale_port")
            if current == target_port:
                raise ValueError("unchanged_port")
            operation = {
                "id": secrets.token_hex(16),
                "status": "queued",
                "stage": "queued",
                "previousPort": current,
                "targetPort": target_port,
                "errorCode": None,
                "updatedAt": now_text(),
            }
            self.operations.append(operation)
            self.operations = self.operations[-10:]
            self._save_state()
            threading.Thread(target=self._run, args=(operation["id"],), daemon=True).start()
            return self._public_operation(operation)

    def _set(self, operation_id, status=None, stage=None, error_code=None):
        with self.lock:
            operation = self._find(operation_id)
            if operation is None:
                return None
            if status is not None:
                operation["status"] = status
            if stage is not None:
                operation["stage"] = stage
            if error_code is not None:
                operation["errorCode"] = error_code
            operation["updatedAt"] = now_text()
            self._save_state()
            return operation

    def _run_command(self, command, cwd=None, timeout=120):
        try:
            result = subprocess.run(
                command,
                cwd=cwd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=timeout,
                check=False,
                env={**os.environ, "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"},
            )
            return result.returncode == 0
        except (OSError, subprocess.SubprocessError):
            return False

    def _compose(self, *args):
        files = ["-f", "docker-compose.yml"]
        if self.tls:
            files += ["-f", "docker-compose.prod-tls.yml"]
        return self._run_command(["docker", "compose", *files, *args], cwd=self.install_dir)

    def _wait_health(self, port, timeout=120):
        import urllib.error
        import urllib.request

        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=3) as response:
                    body = json.loads(response.read(4096).decode("utf-8"))
                    if response.status == 200 and body.get("status") == "ok":
                        return True
            except (OSError, ValueError, urllib.error.URLError, json.JSONDecodeError):
                pass
            time.sleep(2)
        return False

    def _stop_handoff(self):
        with self.lock:
            server = self.handoff
            self.handoff = None
            timer = self.handoff_timer
            self.handoff_timer = None
        if timer is not None:
            timer.cancel()
        if server is not None:
            server.shutdown()
            server.server_close()

    def _start_handoff(self, port, host):
        self._stop_handoff()
        server = ThreadingHTTPServer((host, port), HandoffHandler)
        server.manager = self
        server.daemon_threads = True
        with self.lock:
            self.handoff = server
        threading.Thread(target=server.serve_forever, daemon=True).start()

    def _expire_handoff(self, expected_server):
        with self.lock:
            if self.handoff is not expected_server:
                return
            self.handoff = None
            self.handoff_timer = None
        expected_server.shutdown()
        expected_server.server_close()

    def _restore_nginx(self, backup):
        if not self.tls:
            return True
        try:
            _, mode = read_regular_file(self.nginx_conf)
            atomic_write(self.nginx_conf, backup, mode)
            if not self._run_command(["nginx", "-t"], timeout=20):
                return False
            return True
        except (OSError, ValueError):
            return False

    def _run(self, operation_id):
        operation = self._find(operation_id)
        if operation is None:
            return
        previous = operation["previousPort"]
        target = operation["targetPort"]
        env_backup = None
        env_mode = 0o600
        nginx_backup = None
        nginx_mode = 0o644
        primary_error = "compose_failed"
        try:
            env_backup, env_mode = read_regular_file(self.env_file)
            env_values = parse_env(env_backup.decode("utf-8"))
            embedded = int(env_values.get("WSD_EMBED_PROXY_PORT", "4097") or "4097")
            host = "127.0.0.1" if self.tls else env_values.get("WSD_EMBEDDED_PUBLISH_HOST", "127.0.0.1")
            if not valid_port(target, embedded):
                raise ValueError("invalid_port")
            try:
                with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                    probe.bind((host, target))
            except OSError:
                raise RuntimeError("port_in_use")

            if self.tls:
                nginx_backup, nginx_mode = read_regular_file(self.nginx_conf)
                updated_nginx = replace_nginx_port(nginx_backup.decode("utf-8"), previous, target).encode()
                atomic_write(self.nginx_conf, updated_nginx, nginx_mode)
                if not self._run_command(["nginx", "-t"], timeout=20):
                    raise RuntimeError("nginx_config_invalid")

            updated_env = update_env_port(env_backup.decode("utf-8"), target).encode()
            atomic_write(self.env_file, updated_env, env_mode)

            self._set(operation_id, "running", "stopping")
            if not self._compose("stop", "app"):
                raise RuntimeError("compose_failed")
            try:
                self._start_handoff(previous, host)
            except OSError:
                raise RuntimeError("handoff_unavailable")

            self._set(operation_id, "running", "recreating")
            if not self._compose("up", "-d", "--force-recreate", "app"):
                raise RuntimeError("compose_failed")

            self._set(operation_id, "running", "checking")
            if not self._wait_health(target):
                raise RuntimeError("healthcheck_failed")

            if self.tls:
                self._set(operation_id, "running", "reloading_proxy")
                if not self._run_command(["systemctl", "reload", "nginx"], timeout=30):
                    raise RuntimeError("nginx_reload_failed")

            self._set(operation_id, "succeeded", "complete")
            with self.lock:
                handoff = self.handoff
            timer = threading.Timer(900, self._expire_handoff, args=(handoff,))
            timer.daemon = True
            with self.lock:
                self.handoff_timer = timer
            timer.start()
            return
        except (OSError, UnicodeError, ValueError, RuntimeError) as error:
            code = str(error) if str(error) in ERROR_CODES else "compose_failed"
            primary_error = code

        self._set(operation_id, "rolling_back", "rolling_back", primary_error)
        self._stop_handoff()
        rollback_ok = True
        try:
            if env_backup is None:
                env_backup, env_mode = read_regular_file(self.env_file)
            atomic_write(self.env_file, env_backup, env_mode)
            if self.tls:
                if nginx_backup is None:
                    nginx_backup, nginx_mode = read_regular_file(self.nginx_conf)
                rollback_ok = self._restore_nginx(nginx_backup)
            rollback_ok = self._compose("up", "-d", "--force-recreate", "app") and rollback_ok
            rollback_ok = self._wait_health(previous) and rollback_ok
            if self.tls:
                rollback_ok = self._run_command(["systemctl", "reload", "nginx"], timeout=30) and rollback_ok
        except (OSError, UnicodeError, ValueError):
            rollback_ok = False
        self._set(
            operation_id,
            "failed",
            "rollback_complete" if rollback_ok else "rollback_failed",
            primary_error if rollback_ok else "rollback_failed",
        )

    def recover_interrupted(self):
        with self.lock:
            interrupted = [
                operation for operation in self.operations
                if operation.get("status") in ("queued", "running", "rolling_back")
            ]
        if not interrupted:
            return
        operation = interrupted[-1]
        self._set(operation["id"], "rolling_back", "rolling_back", "manager_interrupted")
        previous = operation.get("previousPort")
        try:
            env_data, mode = read_regular_file(self.env_file)
            atomic_write(self.env_file, update_env_port(env_data.decode("utf-8"), previous).encode(), mode)
            if self.tls:
                nginx_data, nginx_mode = read_regular_file(self.nginx_conf)
                updated = restore_nginx_port(
                    nginx_data.decode("utf-8"),
                    previous,
                    operation["targetPort"],
                ).encode()
                atomic_write(self.nginx_conf, updated, nginx_mode)
                if not self._run_command(["nginx", "-t"], timeout=20):
                    raise RuntimeError("rollback_failed")
            if not self._compose("up", "-d", "--force-recreate", "app") or not self._wait_health(previous):
                raise RuntimeError("rollback_failed")
            if self.tls and not self._run_command(["systemctl", "reload", "nginx"], timeout=30):
                raise RuntimeError("rollback_failed")
            self._set(operation["id"], "failed", "rollback_complete", "manager_interrupted")
        except (OSError, UnicodeError, ValueError, RuntimeError):
            self._set(operation["id"], "failed", "rollback_failed", "rollback_failed")


class ManagerHandler(BaseHTTPRequestHandler):
    server_version = "MadarPortManager"

    def log_message(self, _format, *_args):
        return

    def _send(self, status, payload):
        body = json.dumps(payload, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self):
        try:
            expected = self.server.token
        except AttributeError:
            return False
        supplied = self.headers.get("Authorization", "")
        return secrets.compare_digest(supplied, f"Bearer {expected}")

    def do_GET(self):
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        if self.path == "/v1/health":
            return self._send(200, {
                "available": True,
                "tls": self.server.manager.tls,
                "latestOperation": self.server.manager.latest(),
            })
        prefix = "/v1/port-change/"
        if self.path.startswith(prefix):
            operation_id = unquote(self.path[len(prefix):])
            if not OPERATION_ID.fullmatch(operation_id):
                return self._send(404, {"error": "not_found"})
            result = self.server.manager.status(operation_id)
            return self._send(200, result) if result else self._send(404, {"error": "not_found"})
        return self._send(404, {"error": "not_found"})

    def do_POST(self):
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        if self.path != "/v1/port-change":
            return self._send(404, {"error": "not_found"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 1 or length > 128:
                raise ValueError()
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(body, dict) or set(body) != {"port", "expectedPort"}:
                raise ValueError()
            result = self.server.manager.start(body["port"], body["expectedPort"])
            return self._send(202, result)
        except ValueError:
            return self._send(400, {"error": "invalid_request"})
        except RuntimeError as error:
            code = str(error)
            status = 409 if code in ("operation_in_progress", "stale_port") else 503
            return self._send(status, {"error": code})


class HandoffHandler(ManagerHandler):
    def _authorized(self):
        return True

    def _send_handoff_page(self, operation):
        if operation is None:
            return self._send(503, {"error": "port_change_unavailable"})
        operation_id = operation["id"]
        html = f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Madar is restarting</title>
<body style="font:16px system-ui,sans-serif;background:#10131a;color:#e8eaf0;padding:3rem">
<h1>Madar is restarting</h1><p id="state">The dashboard port is being updated. This page will reconnect automatically.</p>
<script>
const operationId = "{operation_id}";
const tls = {str(self.server.manager.tls).lower()};
async function check() {{
  try {{
    const response = await fetch("/api/server/port-change/" + operationId, {{
      headers: {{ Authorization: "Bearer " + (localStorage.getItem("wsd.token") || "") }},
      cache: "no-store"
    }});
    const operation = await response.json();
    if (operation.status === "succeeded") {{
      if (tls) location.reload();
      else {{
        const url = new URL(location.href);
        url.port = String(operation.targetPort);
        location.replace(url.href);
      }}
      return;
    }}
    if (operation.status === "failed") {{
      location.reload();
      return;
    }}
    document.getElementById("state").textContent = "Madar is " + operation.stage.replaceAll("_", " ") + "…";
  }} catch {{}}
  setTimeout(check, 1500);
}}
check();
</script></body></html>""".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(html)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; style-src 'unsafe-inline'")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(html)

    def do_GET(self):
        prefix = "/api/server/port-change/"
        if self.path.startswith(prefix):
            operation_id = unquote(self.path[len(prefix):])
            if not OPERATION_ID.fullmatch(operation_id):
                return self._send(404, {"error": "not_found"})
            result = self.server.manager.status(operation_id)
            return self._send(200, result) if result else self._send(404, {"error": "not_found"})
        return self._send_handoff_page(self.server.manager.latest())


class ManagerServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def configure(args):
    env_path = Path(args.env_file)
    raw, _ = read_regular_file(env_path)
    token_path = Path(args.token_file)
    token_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        token_data, _ = read_regular_file(token_path)
        token = token_data.decode("ascii").strip()
        if not re.fullmatch(r"[a-f0-9]{64}", token):
            raise ValueError()
    except (OSError, ValueError, UnicodeError):
        token = secrets.token_hex(32)
    atomic_write(token_path, (token + "\n").encode(), 0o600)

    updates = {
        "WSD_PORT_MANAGER_TOKEN": token,
    }
    text = raw.decode("utf-8")
    for key, value in updates.items():
        lines = text.splitlines(keepends=True)
        matches = [index for index, line in enumerate(lines) if re.match(rf"^\s*(?:export\s+)?{key}\s*=", line)]
        if len(matches) > 1:
            raise ValueError(f"duplicate {key} assignments")
        newline = "\r\n" if "\r\n" in text else "\n"
        if matches:
            index = matches[0]
            ending = "\r\n" if lines[index].endswith("\r\n") else "\n" if lines[index].endswith("\n") else ""
            lines[index] = f"{key}={value}{ending}"
        else:
            if lines and not lines[-1].endswith(("\n", "\r")):
                lines[-1] += newline
            lines.append(f"{key}={value}{newline}")
        text = "".join(lines)
    atomic_write(env_path, text.encode(), 0o600)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--configure", action="store_true")
    parser.add_argument("--env-file", default=os.environ.get("MADAR_PORT_MANAGER_ENV"))
    parser.add_argument("--token-file", default=os.environ.get("MADAR_PORT_MANAGER_TOKEN_FILE"))
    parser.add_argument("--state-file", default=os.environ.get("MADAR_PORT_MANAGER_STATE", "/var/lib/madar-port-manager/state.json"))
    parser.add_argument("--install-dir", default=os.environ.get("MADAR_DIR"))
    parser.add_argument("--bind-host", default=os.environ.get("MADAR_PORT_MANAGER_BIND_HOST"))
    parser.add_argument("--tls", action="store_true", default=os.environ.get("MADAR_PORT_MANAGER_TLS") == "1")
    parser.add_argument("--nginx-conf", default=os.environ.get("MADAR_NGINX_CONF", "/etc/nginx/conf.d/madar.conf"))
    args = parser.parse_args()

    if args.configure:
        if not args.env_file or not args.token_file:
            parser.error("--env-file and --token-file are required for --configure")
        configure(args)
        return

    if not all((args.env_file, args.token_file, args.install_dir, args.bind_host)):
        parser.error("manager configuration is incomplete")
    token_data, _ = read_regular_file(args.token_file)
    token = token_data.decode("ascii").strip()
    if not re.fullmatch(r"[a-f0-9]{64}", token):
        raise SystemExit("invalid manager token file")

    manager = PortManager(
        args.install_dir,
        args.env_file,
        args.token_file,
        args.state_file,
        args.bind_host,
        args.tls,
        args.nginx_conf,
    )
    manager.recover_interrupted()
    server = ManagerServer((args.bind_host, MANAGER_PORT), ManagerHandler)
    server.manager = manager
    server.token = token
    server.serve_forever()


if __name__ == "__main__":
    main()
