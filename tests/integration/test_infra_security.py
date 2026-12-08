"""Credential boundaries and subscriber process regressions without Docker."""

import contextlib
import io
import re
import subprocess
import unittest
from pathlib import Path
from unittest import mock

import test_local_infra as infra


class ClientCredentialTests(unittest.TestCase):
    def test_only_selected_identity_files_are_mounted_read_only(self):
        case = infra.LocalInfrastructureTest("test_local_infrastructure")
        case.certs = Path("/private/test-certificates")
        case.project = "unit-test"
        for identity in (None, "gw-a", "gw-b", "backend", "unknown", "wrong"):
            with self.subTest(identity=identity):
                command = case.client(identity, "mosquitto_pub")
                mounts = [command[index + 1] for index, arg in enumerate(command) if arg == "--mount"]
                names = ["ca.crt"] + ([] if identity is None else [f"{identity}.crt", f"{identity}.key"])
                self.assertEqual(mounts, [
                    f"type=bind,src={case.certs / name},dst=/certs/{name},readonly" for name in names])


class SubscriberProcessTests(unittest.TestCase):
    def setUp(self):
        self.output = self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        self.case = infra.LocalInfrastructureTest("test_local_infrastructure")
        self.case.project = "unit-test"
        self.case.certs = Path("/private/test-certificates")
        self.case.publish = mock.Mock()
        self.process = mock.Mock()
        self.process.returncode = 27
        self.process.poll.return_value = 27
        self.process.communicate.return_value = (b"Timed out\n", None)
        self.popen = self.enterContext(mock.patch.object(infra.subprocess, "Popen", return_value=self.process))
        self.remove = self.enterContext(mock.patch.object(
            infra.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "", "")))
        self.enterContext(mock.patch.object(infra.select, "select", return_value=([self.process.stdout], [], [])))
        self.read = self.enterContext(mock.patch.object(
            infra.os, "read", return_value=b"received SUBACK\nSubscribed (mid: 1): 1\n"))

    def exchange(self, allowed=False):
        self.case.exchange("gw-b", "backend", "iot/v1/gw/gw-a/downlink/command", allowed)

    def assert_owned_container_removed(self):
        command = self.popen.call_args.args[0]
        name = command[command.index("--name") + 1]
        self.assertTrue(name.startswith("unit-test-sub-"))
        self.remove.assert_called_once_with(["docker", "rm", "-f", name],
                                            capture_output=True, text=True, timeout=10)
        self.process.stdout.close.assert_called_once()

    def test_docker_teardown_can_outlast_old_process_deadline(self):
        completed = False

        def communicate(timeout):
            nonlocal completed
            if not completed and timeout < 12:
                raise subprocess.TimeoutExpired("docker run", timeout)
            completed = True
            return b"Timed out\n", None

        self.process.communicate.side_effect = communicate
        self.exchange()
        command = self.popen.call_args.args[0]
        self.assertEqual(command[command.index("-W") + 1], "45")
        self.assert_owned_container_removed()

    def test_process_timeout_is_not_authorization_success_and_cleans_owned_container(self):
        self.process.poll.return_value = None
        self.process.communicate.side_effect = [
            subprocess.TimeoutExpired("docker run", 60, output=b"partial debug output\n"), (b"", None)]
        with self.assertRaisesRegex(AssertionError, "Docker subscriber process timeout.*gw-b") as error:
            self.exchange()
        self.assertIn("NOT_VERIFIED", str(error.exception))
        self.assertIn("partial debug output", str(error.exception))
        self.process.kill.assert_called_once()
        self.process.communicate.assert_has_calls([mock.call(timeout=60), mock.call(timeout=10)])
        self.assert_owned_container_removed()

    def test_slow_publisher_cannot_turn_an_expired_window_into_negative_success(self):
        elapsed = 0

        def publish(*args):
            nonlocal elapsed
            elapsed = 38

        self.case.publish.side_effect = publish
        with mock.patch.object(infra.time, "monotonic", side_effect=lambda: elapsed):
            with self.assertRaisesRegex(AssertionError, "consumed the negative receive window"):
                self.exchange()
        self.assert_owned_container_removed()
        self.assertNotIn("PASS:", self.output.getvalue())

    def test_negative_receive_rejects_payload_and_unexpected_exit_codes(self):
        for code, output in ((0, b"issue16-smoke\n"), (27, b"issue16-smoke\n"),
                             (1, b"TLS failure\n"), (125, b"Docker failure\n")):
            with self.subTest(code=code):
                self.process.returncode = code
                self.process.communicate.return_value = (output, None)
                with self.assertRaises(AssertionError):
                    self.exchange()

    def test_missing_suback_does_not_publish_and_still_cleans_process(self):
        self.read.return_value = b""
        self.process.poll.return_value = None
        with self.assertRaisesRegex(AssertionError, "received SUBACK"):
            self.exchange()
        self.case.publish.assert_not_called()
        self.process.kill.assert_called_once()
        self.assert_owned_container_removed()

    def test_publisher_failure_still_cleans_subscriber(self):
        self.case.publish.side_effect = RuntimeError("publisher failed")
        self.process.poll.return_value = None
        with self.assertRaisesRegex(RuntimeError, "publisher failed"):
            self.exchange()
        self.process.kill.assert_called_once()
        self.assert_owned_container_removed()

    def test_positive_receive_still_requires_payload_and_success(self):
        for code, output in ((0, b"issue16-smoke\n"), (0, b""), (27, b"issue16-smoke\n")):
            with self.subTest(code=code, output=output):
                self.process.returncode = code
                self.process.communicate.return_value = (output, None)
                if code == 0 and output:
                    self.exchange(allowed=True)
                else:
                    with self.assertRaises(AssertionError):
                        self.exchange(allowed=True)

    def test_container_cleanup_error_is_not_ignored(self):
        self.remove.return_value = subprocess.CompletedProcess([], 1, "", "permission denied")
        with self.assertRaisesRegex(AssertionError, "Subscriber container cleanup failed"):
            self.exchange()
        self.assertNotIn("PASS:", self.output.getvalue())

    def test_container_removal_timeout_fails_with_a_bounded_wait(self):
        self.remove.side_effect = subprocess.TimeoutExpired("docker rm", 10)
        with self.assertRaises(subprocess.TimeoutExpired):
            self.exchange()
        self.assert_owned_container_removed()
        self.assertNotIn("PASS:", self.output.getvalue())

    def test_container_removal_still_runs_when_local_reap_times_out(self):
        self.process.communicate.side_effect = [(b"Timed out\n", None),
                                               subprocess.TimeoutExpired("docker run", 10)]
        with self.assertRaises(subprocess.TimeoutExpired):
            self.exchange()
        self.assert_owned_container_removed()


def _strip_nginx_comments(text: str) -> str:
    """Strip `#` comments while preserving `#` inside single/double quotes."""
    out = []
    in_quote = None
    escaped = False
    i = 0
    length = len(text)
    while i < length:
        ch = text[i]
        if in_quote:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == in_quote:
                in_quote = None
            i += 1
        elif ch in ("'", '"'):
            in_quote = ch
            out.append(ch)
            i += 1
        elif ch == "#":
            while i < length and text[i] != "\n":
                i += 1
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def _normalize_nginx_stmt(stmt: str) -> str:
    return " ".join(stmt.split())


def _parse_nginx_block(body: str) -> tuple[list[str], list[tuple[str, str]]]:
    """Parse one Nginx block level into (directives, [(block_header, inner_body)])."""
    directives: list[str] = []
    blocks: list[tuple[str, str]] = []
    buf: list[str] = []
    in_quote = None
    escaped = False
    i = 0
    length = len(body)

    while i < length:
        ch = body[i]
        if in_quote:
            buf.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == in_quote:
                in_quote = None
            i += 1
            continue

        if ch in ("'", '"'):
            in_quote = ch
            buf.append(ch)
            i += 1
        elif ch == ";":
            stmt = _normalize_nginx_stmt("".join(buf))
            if stmt:
                directives.append(stmt)
            buf = []
            i += 1
        elif ch == "{":
            header = _normalize_nginx_stmt("".join(buf))
            buf = []
            depth = 1
            i += 1
            start = i
            block_quote = None
            block_escaped = False
            while i < length and depth > 0:
                c = body[i]
                if block_quote:
                    if block_escaped:
                        block_escaped = False
                    elif c == "\\":
                        block_escaped = True
                    elif c == block_quote:
                        block_quote = None
                elif c in ("'", '"'):
                    block_quote = c
                elif c == "{":
                    depth += 1
                elif c == "}":
                    depth -= 1
                    if depth == 0:
                        break
                i += 1
            if depth != 0:
                raise AssertionError(f"Unbalanced braces in Nginx block: {header!r}")
            blocks.append((header, body[start:i]))
            i += 1
        elif ch == "}":
            raise AssertionError("Unexpected closing brace '}' in Nginx config")
        else:
            buf.append(ch)
            i += 1

    trailing = _normalize_nginx_stmt("".join(buf))
    if trailing:
        raise AssertionError(f"Unexpected trailing token in Nginx config: {trailing!r}")
    return directives, blocks


class ReverseProxyConfigTests(unittest.TestCase):
    NGINX_CONF = Path(__file__).resolve().parents[2] / "deploy" / "reverse-proxy" / "nginx.conf"

    REQUIRED_UPLOAD_LOCATIONS = {
        "= /api/v1/maps",
        "~ ^/api/v1/maps/[^/]+/image$",
    }

    REQUIRED_DEFAULT_LOCATIONS = {
        "= /healthz",
        "= /api/v1/ws/realtime",
        "/api/v1/",
        "/",
    }

    REQUIRED_UPLOAD_PROXY_DIRECTIVES = (
        "proxy_pass http://backend:8080",
        "proxy_http_version 1.1",
        "proxy_set_header Host $host",
        "proxy_set_header X-Real-IP $remote_addr",
        "proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for",
        "proxy_set_header X-Forwarded-Proto $scheme",
    )

    REQUIRED_SERVER_SECURITY_HEADERS = (
        'add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always',
        'add_header X-Content-Type-Options "nosniff" always',
        'add_header X-Frame-Options "SAMEORIGIN" always',
        'add_header Referrer-Policy "strict-origin-when-cross-origin" always',
    )

    def _load_parsed_nginx(self):
        raw = self.NGINX_CONF.read_text(encoding="utf-8")
        cleaned = _strip_nginx_comments(raw)
        _, root_blocks = _parse_nginx_block(cleaned)

        http_blocks = [body for header, body in root_blocks if header == "http"]
        self.assertEqual(len(http_blocks), 1, "Expected exactly one http {} block")
        http_directives, http_subblocks = _parse_nginx_block(http_blocks[0])

        server_blocks = [body for header, body in http_subblocks if header == "server"]
        self.assertEqual(len(server_blocks), 1, "Expected exactly one server {} block")
        server_directives, server_subblocks = _parse_nginx_block(server_blocks[0])

        locations: dict[str, list[str]] = {}
        for header, body in server_subblocks:
            self.assertTrue(
                header.startswith("location "),
                f"Unexpected sub-block inside server {{}}: {header!r}",
            )
            loc_key = header[len("location "):].strip()
            self.assertNotIn(loc_key, locations, f"Duplicate location block: {loc_key!r}")
            loc_directives, loc_nested = _parse_nginx_block(body)
            self.assertEqual(loc_nested, [], f"Unexpected nested block inside location {loc_key!r}")
            locations[loc_key] = loc_directives

        return http_directives, server_directives, locations

    def test_default_client_max_body_size_stays_1m_and_only_map_uploads_override_to_16m(self):
        http_directives, server_directives, locations = self._load_parsed_nginx()

        http_body_limits = [d for d in http_directives if d.startswith("client_max_body_size ")]
        self.assertEqual(http_body_limits, ["client_max_body_size 1m"])

        server_body_limits = [d for d in server_directives if d.startswith("client_max_body_size ")]
        self.assertEqual(server_body_limits, [])

        override_locations = {
            loc_key
            for loc_key, directives in locations.items()
            if any(d.startswith("client_max_body_size ") for d in directives)
        }
        self.assertEqual(override_locations, self.REQUIRED_UPLOAD_LOCATIONS)

        for loc_key in self.REQUIRED_UPLOAD_LOCATIONS:
            with self.subTest(location=loc_key):
                directives = locations[loc_key]
                limits = [d for d in directives if d.startswith("client_max_body_size ")]
                self.assertEqual(limits, ["client_max_body_size 16m"])
                for expected in self.REQUIRED_UPLOAD_PROXY_DIRECTIVES:
                    self.assertIn(expected, directives)

    def test_upload_locations_inherit_server_security_headers_and_default_locations_remain_intact(self):
        _, server_directives, locations = self._load_parsed_nginx()

        for header_directive in self.REQUIRED_SERVER_SECURITY_HEADERS:
            self.assertIn(header_directive, server_directives)

        for loc_key in self.REQUIRED_UPLOAD_LOCATIONS:
            with self.subTest(upload_location=loc_key):
                add_headers = [d for d in locations[loc_key] if d.startswith("add_header ")]
                self.assertEqual(
                    add_headers,
                    [],
                    f"location {loc_key!r} must not declare add_header so server security headers are inherited",
                )

        for loc_key in self.REQUIRED_DEFAULT_LOCATIONS:
            with self.subTest(default_location=loc_key):
                self.assertIn(loc_key, locations)
                limits = [d for d in locations[loc_key] if d.startswith("client_max_body_size ")]
                self.assertEqual(limits, [])

    def test_map_image_upload_location_regex_matches_only_valid_upload_paths(self):
        _, _, locations = self._load_parsed_nginx()
        regex_key = "~ ^/api/v1/maps/[^/]+/image$"
        self.assertIn(regex_key, locations)
        pattern = re.compile(regex_key[len("~ "):])

        for valid_path in ("/api/v1/maps/42/image", "/api/v1/maps/map-uuid-1/image"):
            with self.subTest(valid_path=valid_path):
                self.assertIsNotNone(pattern.search(valid_path))

        for invalid_path in (
            "/api/v1/maps/42",
            "/api/v1/maps/42/image/extra",
            "/api/v1/maps//image",
            "/api/v1/devices/1/image",
        ):
            with self.subTest(invalid_path=invalid_path):
                self.assertIsNone(pattern.search(invalid_path))


if __name__ == "__main__":
    unittest.main()
