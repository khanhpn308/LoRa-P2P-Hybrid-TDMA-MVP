"""Contract tests for Mosquitto mTLS ACL rules (deploy/mosquitto/acl).

Verifies least-privilege ACL entries for lab test-mode downlink topics
(Issue #534) across provisioned Gateway identities and the Backend identity.
"""

from pathlib import Path
import unittest


REPO_ROOT = Path(__file__).resolve().parents[2]
ACL_PATH = REPO_ROOT / "deploy" / "mosquitto" / "acl"


def parse_mosquitto_acl(acl_text: str) -> dict[str, list[tuple[str, str]]]:
    """Parse per-user Mosquitto ACL rules into {username: [(permission, topic), ...]}."""
    rules: dict[str, list[tuple[str, str]]] = {}
    current_user: str | None = None

    for line_no, raw_line in enumerate(acl_text.splitlines(), start=1):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue

        parts = line.split()
        if parts[0] == "user":
            if len(parts) != 2:
                raise AssertionError(f"Malformed user directive at line {line_no}: {raw_line!r}")
            current_user = parts[1]
            rules.setdefault(current_user, [])
            continue

        if parts[0] == "topic":
            if current_user is None:
                raise AssertionError(f"Topic rule outside any user block at line {line_no}: {raw_line!r}")
            if len(parts) == 2:
                # Mosquitto defaults `topic <pattern>` without access specifier to readwrite.
                permission, topic = "readwrite", parts[1]
            elif len(parts) == 3:
                permission, topic = parts[1], parts[2]
            else:
                raise AssertionError(f"Malformed topic directive at line {line_no}: {raw_line!r}")
            rules[current_user].append((permission, topic))
            continue

        raise AssertionError(f"Unexpected ACL directive at line {line_no}: {raw_line!r}")

    return rules


class TestMosquittoACLContract(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.acl_text = ACL_PATH.read_text(encoding="utf-8")
        cls.rules = parse_mosquitto_acl(cls.acl_text)

    def test_required_user_blocks_exist(self) -> None:
        for user in ("gw-a", "gw-b", "backend"):
            self.assertIn(user, self.rules, f"Missing expected user block: {user}")

    def test_test_mode_downlink_positive_rules(self) -> None:
        self.assertIn(
            ("read", "iot/v1/gw/gw-a/downlink/test-mode"),
            self.rules["gw-a"],
            "gw-a must be allowed to read its own downlink/test-mode topic",
        )
        self.assertIn(
            ("read", "iot/v1/gw/gw-b/downlink/test-mode"),
            self.rules["gw-b"],
            "gw-b must be allowed to read its own downlink/test-mode topic",
        )
        self.assertIn(
            ("write", "iot/v1/gw/+/downlink/test-mode"),
            self.rules["backend"],
            "backend must be allowed to write downlink/test-mode across gateways",
        )

    def test_gateway_provisioning_comment_guidance_exists(self) -> None:
        comments = "\n".join(
            line.strip()
            for line in self.acl_text.splitlines()
            if line.strip().startswith("#")
        )
        self.assertIn(
            "iot/v1/gw/<gw-id>/downlink/test-mode",
            comments,
            "ACL must document that every other mTLS-provisioned Gateway needs its own downlink/test-mode read entry",
        )
        self.assertIn(
            "mTLS",
            comments,
            "ACL comment guidance should explicitly reference mTLS-provisioned Gateways",
        )

    def test_gateways_cannot_write_or_readwrite_test_mode_topics(self) -> None:
        for gw in ("gw-a", "gw-b"):
            for permission, topic in self.rules[gw]:
                if "downlink/test-mode" in topic or topic == "#" or topic.endswith("/#"):
                    self.assertNotIn(
                        permission,
                        ("write", "readwrite"),
                        f"{gw} must not have {permission} on {topic}",
                    )

    def test_gateways_have_no_cross_gateway_or_wildcard_read_on_test_mode(self) -> None:
        forbidden_by_gw = {
            "gw-a": {
                "iot/v1/gw/gw-b/downlink/test-mode",
                "iot/v1/gw/+/downlink/test-mode",
                "iot/v1/gw/#",
                "#",
            },
            "gw-b": {
                "iot/v1/gw/gw-a/downlink/test-mode",
                "iot/v1/gw/+/downlink/test-mode",
                "iot/v1/gw/#",
                "#",
            },
        }
        for gw, forbidden_topics in forbidden_by_gw.items():
            for permission, topic in self.rules[gw]:
                self.assertNotIn(
                    topic,
                    forbidden_topics,
                    f"{gw} must not have {permission} access to {topic}",
                )
                self.assertNotIn(
                    "#",
                    topic,
                    f"{gw} must not have multi-level wildcard '#' in topic {topic}",
                )
                if "downlink/test-mode" in topic:
                    self.assertNotIn(
                        "+",
                        topic,
                        f"{gw} must not have wildcard '+' on downlink/test-mode topic {topic}",
                    )

    def test_backend_cannot_read_or_readwrite_test_mode_downlink(self) -> None:
        for permission, topic in self.rules["backend"]:
            if "downlink/test-mode" in topic or topic == "#" or topic.endswith("/#"):
                self.assertNotIn(
                    permission,
                    ("read", "readwrite"),
                    f"backend must not have {permission} on {topic}",
                )


if __name__ == "__main__":
    unittest.main()
