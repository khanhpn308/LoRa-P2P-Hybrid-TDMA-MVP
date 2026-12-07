#!/usr/bin/env python3
"""Issue #15: REST/OpenAPI and WSS schema conformance (not integration or G4 PASS).

Run: python3 -m unittest discover -s tests/contract -p 'test_*.py' -v
Dependencies: python3 -m pip install -r contracts/tests/requirements.txt
Do NOT interpret contract-level tests as approved AuthN, runtime, RF or real WSS success.
"""
import json
import unittest
from pathlib import Path

import yaml
from jsonschema import Draft202012Validator, FormatChecker
from openapi_spec_validator import validate_spec

ROOT = Path(__file__).resolve().parents[2]
API = ROOT / "contracts" / "api"
FORMAT = FormatChecker()


class ApiContractTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.openapi = yaml.safe_load((API / "openapi.yaml").read_text(encoding="utf-8"))
        cls.wss_schema = json.loads((API / "schemas" / "realtime-event.schema.json").read_text(encoding="utf-8"))

    def test_openapi_spec_and_protected_operations(self):
        self.assertEqual(self.openapi["openapi"], "3.0.3")
        validate_spec(self.openapi)
        operations = {}
        for path, item in self.openapi["paths"].items():
            for method, op in item.items():
                if method.lower() not in {"get", "post", "put", "patch", "delete"}:
                    continue
                self.assertNotIn(op["operationId"], operations)
                operations[op["operationId"]] = op
                if path not in ("/healthz", "/api/v1/auth/login"):
                    self.assertTrue(op["x-roles"], (path, method))
                    self.assertTrue({"401", "403"}.issubset(op["responses"]), (path, method))
        expected_operation_ids = {
            "admin_test_mode_start",
            "admin_test_mode_status",
            "admin_test_mode_stop",
            "alerts_acknowledge",
            "alerts_list",
            "audit_list",
            "auth_login",
            "channels_get_assignment",
            "channels_list",
            "channels_release",
            "channels_request",
            "devices_provision",
            "gateways_status",
            "health_liveness",
            "maps_calibrate",
            "maps_create",
            "maps_delete",
            "maps_get",
            "maps_get_image",
            "maps_list",
            "maps_replace_image",
            "maps_reset_calibration",
            "maps_update",
            "nodes_command",
            "nodes_command_get",
            "nodes_list",
            "nodes_telemetry",
            "spatial_gateway_placement_delete",
            "spatial_gateway_placement_upsert",
            "spatial_node_placement_delete",
            "spatial_node_placement_upsert",
            "spatial_placements_list",
            "zones_create",
            "zones_delete",
            "zones_list",
            "zones_update",
        }
        self.assertEqual(set(operations.keys()), expected_operation_ids)
        self.assertEqual(len(operations), 36)

        # Removed TDMA schedule endpoints must remain absent per ADR-0004
        removed_schedule_endpoints = (
            "/api/v1/gateways/{gw_id}/schedules/generate",
            "/api/v1/gateways/{gw_id}/schedules/{schedule_id}",
            "/api/v1/gateways/{gw_id}/schedules/{schedule_id}/review",
            "/api/v1/gateways/{gw_id}/schedules/{schedule_id}/activation-requests",
        )
        for endpoint in removed_schedule_endpoints:
            self.assertNotIn(
                endpoint,
                self.openapi["paths"],
                f"Superseded TDMA endpoint must remain absent: {endpoint}",
            )
        self.assertNotIn("schedules_review", operations)
        self.assertNotIn("schedules_request_activation", operations)
        self.assertNotIn("schedules_generate", operations)
        self.assertNotIn("schedules_get", operations)

        expected = {
            "nodes_command_get": "get",
            "channels_list": "get",
            "channels_request": "post",
            "channels_get_assignment": "get",
            "channels_release": "delete",
        }
        for name in expected:
            self.assertIn(name, operations)
        self.assertEqual(operations["nodes_command_get"]["x-roles"], ["ADMIN", "OPERATOR", "VIEWER"])
        self.assertEqual(operations["channels_list"]["x-roles"], ["ADMIN", "OPERATOR", "VIEWER"])
        self.assertEqual(operations["channels_request"]["x-roles"], ["ADMIN", "OPERATOR"])
        self.assertEqual(operations["channels_get_assignment"]["x-roles"], ["ADMIN", "OPERATOR", "VIEWER"])
        self.assertEqual(operations["channels_release"]["x-roles"], ["ADMIN"])
        self.assertEqual(operations["admin_test_mode_start"]["x-roles"], ["ADMIN"])
        self.assertEqual(operations["admin_test_mode_status"]["x-roles"], ["ADMIN"])
        self.assertEqual(operations["admin_test_mode_stop"]["x-roles"], ["ADMIN"])
        self.assertIn("409", operations["admin_test_mode_stop"]["responses"])
        self.assertIn("WWW-Authenticate", self.openapi["components"]["responses"]["Unauthorized"]["headers"])
        telemetry_get = self.openapi["paths"]["/api/v1/nodes/{node_id}/telemetry"]["get"]
        self.assertTrue(telemetry_get.get("deprecated"), "Legacy telemetry must be marked deprecated")

    def test_spatial_rbac_conflicts_and_additive_node_fields(self):
        operations = {}
        for item in self.openapi["paths"].values():
            for method, op in item.items():
                if method.lower() in {"get", "post", "put", "patch", "delete"}:
                    operations[op["operationId"]] = op

        read_ops = (
            "maps_list",
            "maps_get",
            "maps_get_image",
            "zones_list",
            "spatial_placements_list",
        )
        write_ops = (
            "maps_create",
            "maps_update",
            "maps_calibrate",
            "maps_reset_calibration",
            "zones_create",
            "zones_update",
            "zones_delete",
            "spatial_node_placement_upsert",
            "spatial_node_placement_delete",
        )
        admin_ops = (
            "maps_replace_image",
            "maps_delete",
            "spatial_gateway_placement_upsert",
            "spatial_gateway_placement_delete",
        )
        for op_id in read_ops:
            self.assertEqual(operations[op_id]["x-roles"], ["ADMIN", "OPERATOR", "VIEWER"], op_id)
        for op_id in write_ops:
            self.assertEqual(operations[op_id]["x-roles"], ["ADMIN", "OPERATOR"], op_id)
        for op_id in admin_ops:
            self.assertEqual(operations[op_id]["x-roles"], ["ADMIN"], op_id)

        conflict_ops = (
            "maps_update",
            "maps_replace_image",
            "maps_delete",
            "maps_calibrate",
            "maps_reset_calibration",
            "zones_create",
            "zones_update",
            "zones_delete",
            "spatial_node_placement_upsert",
            "spatial_node_placement_delete",
            "spatial_gateway_placement_upsert",
            "spatial_gateway_placement_delete",
        )
        for op_id in conflict_ops:
            self.assertEqual(
                operations[op_id]["responses"]["409"]["$ref"],
                "#/components/responses/Conflict",
                op_id,
            )

        conflict_resp = self.openapi["components"]["responses"]["Conflict"]
        self.assertEqual(
            conflict_resp["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/Error",
        )
        for status_code, resp_name in (("413", "PayloadTooLarge"), ("415", "UnsupportedMediaType")):
            for op_id in ("maps_create", "maps_replace_image"):
                self.assertEqual(
                    operations[op_id]["responses"][status_code]["$ref"],
                    f"#/components/responses/{resp_name}",
                    (op_id, status_code),
                )
            self.assertEqual(
                self.openapi["components"]["responses"][resp_name]["content"]["application/json"]["schema"]["$ref"],
                "#/components/schemas/Error",
            )

        expected_conflict_codes = [
            "MAP_IN_USE_CONFIRM_REQUIRED",
            "ASPECT_RATIO_MISMATCH_CONFIRM_REQUIRED",
            "ZONE_OVERLAP",
            "REVISION_CONFLICT",
            "GATEWAY_HAS_BOUND_NODES_CONFIRM_REQUIRED",
            "GATEWAY_NOT_ASSIGNED_TO_MAP",
            "NODE_MAP_MISMATCH_WITH_GATEWAY",
            "NODE_DEVICE_IDENTITY_MISSING",
        ]
        self.assertEqual(
            self.openapi["components"]["schemas"]["SpatialConflictCode"]["enum"],
            expected_conflict_codes,
        )

        # Additive NodeSummary.device_mac, nodes_list ?gateway_id=, and Join Approval DTOs
        node_summary_props = self.openapi["components"]["schemas"]["NodeSummary"]["properties"]
        self.assertEqual(node_summary_props["device_mac"]["type"], "string")
        self.assertEqual(node_summary_props["device_mac"]["pattern"], "^[0-9a-f]{12}$")
        self.assertTrue(node_summary_props["device_mac"]["nullable"])

        nodes_list_params = self.openapi["paths"]["/api/v1/nodes"]["get"]["parameters"]
        gw_param = next((p for p in nodes_list_params if p.get("name") == "gateway_id"), None)
        self.assertIsNotNone(gw_param)
        self.assertEqual(gw_param["in"], "query")
        self.assertFalse(gw_param["required"])

        approve_req = self.openapi["components"]["schemas"]["ApproveRequestDTO"]["properties"]
        self.assertTrue(approve_req["map_id"]["nullable"])
        approve_resp = self.openapi["components"]["schemas"]["DeviceJoinRequestApprovalResponse"]["properties"]
        self.assertTrue(approve_resp["map_assignment_warning"]["nullable"])

    def test_post_idempotency_and_async_contract(self):
        paths = self.openapi["paths"]
        for endpoint in (
            "/api/v1/nodes/{node_id}/commands",
        ):
            op = paths[endpoint]["post"]
            self.assertIn("202", op["responses"])
            refs = [p.get("$ref") for p in op.get("parameters", [])]
            self.assertIn("#/components/parameters/IdempotencyKey", refs)
        self.assertNotIn(
            "/api/v1/gateways/{gw_id}/schedules/{schedule_id}/activation-requests",
            paths,
            "Superseded TDMA schedule activation endpoint must remain absent per ADR-0004",
        )
        # Channel request requires IdempotencyKey and returns 201
        channel_op = paths["/api/v1/gateways/{gw_id}/channels/request"]["post"]
        self.assertIn("201", channel_op["responses"])
        channel_refs = [p.get("$ref") for p in channel_op.get("parameters", [])]
        self.assertIn("#/components/parameters/IdempotencyKey", channel_refs)
        self.assertTrue(self.openapi["components"]["parameters"]["IdempotencyKey"]["required"])
        self.assertNotIn("/api/v1/auth/ws-ticket", paths, "D13 auth ticket remains unapproved")

    def test_wss_examples_with_official_json_schema_validator(self):
        Draft202012Validator.check_schema(self.wss_schema)
        casebook = json.loads((API / "examples" / "realtime-cases.json").read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(casebook["cases"]), 14)
        validator = Draft202012Validator(self.wss_schema, format_checker=FORMAT)
        for case in casebook["cases"]:
            with self.subTest(case=case["id"]):
                errors = list(validator.iter_errors(case["message"]))
                self.assertEqual(not errors, case["valid"],
                                 "; ".join(str(e.message) for e in errors[:3]))
        self.assertIn("COMMAND_STATE_CHANGED", self.wss_schema["properties"]["type"]["enum"])
        self.assertIn("NODE_STATUS_CHANGED", self.wss_schema["properties"]["type"]["enum"])

    def test_rest_component_examples(self):
        casebook = json.loads((API / "examples" / "rest-cases.json").read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(casebook["cases"]), 24)
        for case in casebook["cases"]:
            with self.subTest(case=case["id"]):
                component = self.openapi["components"]["schemas"][case["schema"]]
                # The selected component schemas have no OpenAPI 3.0 nullable extension.
                validator = Draft202012Validator(component, format_checker=FORMAT)
                errors = list(validator.iter_errors(case["message"]))
                self.assertEqual(not errors, case["valid"],
                                 "; ".join(str(e.message) for e in errors[:3]))

    def test_identity_and_state_invariants_are_explicit(self):
        telemetry_branch = next(
            b for b in self.wss_schema["allOf"]
            if b["if"]["properties"]["type"].get("const") == "TELEMETRY_UPDATE"
        )
        source_id = telemetry_branch["then"]["properties"]["payload"]["properties"]["event_id"]
        self.assertIn("pattern", source_id)
        self.assertIn("gateway_epoch", source_id["description"])
        command_branch = next(
            b for b in self.wss_schema["allOf"]
            if b["if"]["properties"]["type"].get("const") == "COMMAND_STATE_CHANGED"
        )
        required = command_branch["then"]["properties"]["payload"]["required"]
        self.assertIn("state_revision", required)
        self.assertIn("command_id", required)
        node_status_branch = next(
            b for b in self.wss_schema["allOf"]
            if b["if"]["properties"]["type"].get("const") == "NODE_STATUS_CHANGED"
        )
        node_status_payload = node_status_branch["then"]["properties"]["payload"]
        self.assertFalse(node_status_payload["additionalProperties"])
        self.assertEqual(
            node_status_payload["required"],
            ["gateway_id", "node_id", "status", "updated_at"],
        )
        self.assertEqual(
            node_status_payload["properties"]["status"]["enum"],
            ["ONLINE", "OFFLINE", "UNSYNCED", "UNKNOWN", "WAITING", "HANDSHAKE_FAIL"],
        )
        schedule_state = self.openapi["components"]["schemas"]["ScheduleSummary"]["properties"]["state"]["enum"]
        self.assertEqual(schedule_state, ["PROPOSED", "SENT", "STAGED", "ACTIVE", "REJECTED", "EXPIRED"])


if __name__ == "__main__":
    unittest.main()
