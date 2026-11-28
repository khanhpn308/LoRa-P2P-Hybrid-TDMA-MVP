#!/usr/bin/env python3
"""P08-E Orchestration Overhead Evaluation & Concurrency Ceiling (H2-ORC-07, H2-FBK-08, OD-06).

Measures matched sequential baseline vs. P08 Maker-Checker orchestrated execution
using existing orchestrator/Host gates on disposable isolated workloads, binds
immutable SHA-256 receipts in Journal + evidence directory, and enforces a
fail-closed concurrency ceiling (retaining WIP=1 when live capacity/gain is unverified).
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import math
import os
import pathlib
import platform
import re
import statistics
import subprocess
import sys
import tempfile
from typing import Any, Callable

if __package__ in (None, ""):
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

try:
    from .observability import record_process_signal, redact_data, redact_text
    from .orchestrator import (
        AdmissionError,
        ControlPlaneError,
        PolicyError,
        RoleAccessDenied,
        _read_safe_evidence_bytes,
        admit_run,
        build_rubric_report,
        build_run_policy,
        cancel_run,
        run_maker_checker_loop,
        verify_round_evidence,
    )
    from .p1.state import Journal, StateConflict
    from .snapshot import REFERENCES as SNAPSHOT_REFERENCES
except ImportError:
    from observability import record_process_signal, redact_data, redact_text
    from orchestrator import (
        AdmissionError,
        ControlPlaneError,
        PolicyError,
        RoleAccessDenied,
        _read_safe_evidence_bytes,
        admit_run,
        build_rubric_report,
        build_run_policy,
        cancel_run,
        run_maker_checker_loop,
        verify_round_evidence,
    )
    from p1.state import Journal, StateConflict
    from snapshot import REFERENCES as SNAPSHOT_REFERENCES

SCHEMA_VERSION = "1.0"
BENCHMARK_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$")
SHA40_RE = re.compile(r"^[0-9a-f]{40}$")
SHA64_RE = re.compile(r"^[0-9a-f]{64}$")

VALID_VARIANTS = ("sequential_baseline", "p08_orchestrated")
VALID_MODES = frozenset({"CONTROLLED_FIXTURE", "REPRESENTATIVE_TASK"})
P01_COHORT_TASK_IDS = ("T-FW-01", "T-FW-02", "T-GO-01", "T-WEB-01", "T-CON-01", "T-DOC-01", "T-REC-01")
P10_BLIND_HOLDOUT_IDS = frozenset({"P10-HOLDOUT-01", "P10-HOLDOUT-02"})

DEFAULT_FIXTURE_REL = pathlib.Path("tests/agent_harness/fixtures/overhead/matched_benchmark_cohort.json")


class OverheadError(RuntimeError):
    """Base error for P08-E overhead evaluation."""


class BenchmarkProtocolError(OverheadError):
    """Raised on invalid matched-benchmark configuration, missing cohort fields, or holdout violation."""


class EvidenceBindingError(OverheadError):
    """Raised on missing, tampered, replayed, unmatched, or incomplete trial evidence."""


class ConcurrencyPolicyError(OverheadError):
    """Raised when an unjustified or unsafe concurrency ceiling is requested."""


def _utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def _canonical_sha256(obj: Any) -> str:
    raw = json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _reject_symlink(path: pathlib.Path, *, label: str = "path", stop_at: pathlib.Path | None = None) -> None:
    cur = path
    while True:
        if cur.is_symlink():
            raise EvidenceBindingError(f"Symlink rejected for {label}: {cur}")
        if stop_at is not None and cur == stop_at:
            break
        parent = cur.parent
        if parent == cur:
            break
        cur = parent


def _write_immutable_json(path: pathlib.Path, payload: Any) -> str:
    _reject_symlink(path, label=path.name)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.exists():
        raise EvidenceBindingError(f"Refusing to overwrite immutable evidence artifact: {path}")
    raw = json.dumps(redact_data(payload), indent=2, sort_keys=True, ensure_ascii=False).encode("utf-8")
    path.write_bytes(raw)
    path.chmod(0o444)
    return hashlib.sha256(raw).hexdigest()


def _run_git(repo: pathlib.Path, *args: str, timeout: int = 30) -> str:
    proc = subprocess.run(
        ["git", "-C", str(repo), *args],
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
        timeout=timeout,
    )
    if proc.returncode != 0:
        raise OverheadError(f"git {' '.join(args)} failed: {proc.stderr.strip()[:200]}")
    return proc.stdout.strip()


def _safe_rel_ratio(num: float | int, den: float | int) -> tuple[float | str, str]:
    if den == 0:
        return "N/A", "zero_denominator"
    return round(float(num) / float(den), 6), ""


def _safe_delta_vector(seq_val: Any, orch_val: Any) -> dict[str, Any]:
    if isinstance(seq_val, str) or isinstance(orch_val, str) or seq_val is None or orch_val is None:
        return {
            "absolute": "NOT_VERIFIED",
            "relative": "NOT_VERIFIED",
            "reason": "Telemetry unavailable on one or both variants",
        }
    abs_delta = round(float(orch_val) - float(seq_val), 6)
    rel_val, rel_reason = _safe_rel_ratio(abs_delta, float(seq_val))
    out: dict[str, Any] = {"absolute": abs_delta, "relative": rel_val}
    if rel_reason:
        out["reason"] = rel_reason
    return out


def _variability_stats(values: list[float]) -> dict[str, Any]:
    if not values:
        return {"count": 0, "mean": "N/A", "min": "N/A", "max": "N/A", "stdev": "N/A", "reason": "zero_denominator"}
    mean_v = statistics.mean(values)
    stdev_v = statistics.stdev(values) if len(values) >= 2 else 0.0
    return {
        "count": len(values),
        "mean": round(mean_v, 6),
        "min": round(min(values), 6),
        "max": round(max(values), 6),
        "stdev": round(stdev_v, 6),
    }


def _collect_environment_info() -> dict[str, Any]:
    return {
        "python_version": platform.python_version(),
        "platform": platform.system(),
        "machine": platform.machine(),
        "cross_machine_verified": False,
    }


def load_cohort_fixture(path: pathlib.Path) -> dict[str, Any]:
    _reject_symlink(path, label="cohort_fixture")
    if not path.is_file():
        raise BenchmarkProtocolError(f"Missing cohort fixture: {path}")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise BenchmarkProtocolError("Cohort fixture must be a JSON object")
    return data


def build_overhead_benchmark_plan(
    *,
    benchmark_id: str,
    baseline_revision: str,
    cohort_spec: dict[str, Any],
    repetitions: int | None = None,
    mode: str | None = None,
    issue: int = 445,
    max_wall_seconds_per_trial: int = 120,
) -> dict[str, Any]:
    """Freeze matched benchmark plan, cohort subset, unavailable tasks, and P10 holdout preservation."""
    if not BENCHMARK_ID_RE.fullmatch(str(benchmark_id or "")):
        raise BenchmarkProtocolError(f"Invalid benchmark_id: {benchmark_id!r}")
    if not SHA40_RE.fullmatch(str(baseline_revision or "")):
        raise BenchmarkProtocolError("baseline_revision must be a 40-char lowercase git SHA")
    eff_mode = str(mode or cohort_spec.get("mode") or "CONTROLLED_FIXTURE")
    if eff_mode not in VALID_MODES:
        raise BenchmarkProtocolError(f"Invalid overhead benchmark mode: {eff_mode!r}")
    eff_reps = int(repetitions if repetitions is not None else cohort_spec.get("repetitions", 3))
    if eff_reps < 1 or eff_reps > 10:
        raise BenchmarkProtocolError("repetitions must be in 1..10")
    if type(max_wall_seconds_per_trial) is not int or max_wall_seconds_per_trial < 10:
        raise BenchmarkProtocolError("max_wall_seconds_per_trial must be an integer >= 10")

    matched = dict(cohort_spec.get("matched_constants") or {})
    if not matched.get("sequential_safety_retained", False):
        raise BenchmarkProtocolError("Sequential baseline must retain safety controls and verification")
    if not matched.get("human_approval_required", False):
        raise BenchmarkProtocolError("Both variants must retain human_approval_required=True")
    if matched.get("wip_limit", 1) != 1 or not matched.get("sequential_only", True):
        raise BenchmarkProtocolError("P08-E matched baseline/orchestrated benchmark requires sequential WIP=1")

    raw_tasks = list(cohort_spec.get("p01_cohort_tasks") or [])
    if not raw_tasks:
        raise BenchmarkProtocolError("p01_cohort_tasks must be non-empty")

    executable_tasks: list[dict[str, Any]] = []
    unavailable_tasks: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for t in raw_tasks:
        tid = str(t.get("task_id") or "")
        if not tid or tid in seen_ids:
            raise BenchmarkProtocolError(f"Duplicate or missing task_id in cohort: {tid!r}")
        if tid in P10_BLIND_HOLDOUT_IDS:
            raise BenchmarkProtocolError(f"P10 blind holdout task {tid!r} MUST NOT be included in P08-E cohort")
        seen_ids.add(tid)
        if t.get("available"):
            scope = list(t.get("scope") or [])
            if not scope:
                raise BenchmarkProtocolError(f"Executable task {tid} requires non-empty scope")
            workload = dict(t.get("workload_spec") or {})
            oracle = dict(t.get("oracle_spec") or {})
            if not workload or not oracle:
                raise BenchmarkProtocolError(f"Executable task {tid} requires workload_spec and oracle_spec")
            entry = {
                "task_id": tid,
                "domain": str(t.get("domain") or "harness"),
                "title": str(t.get("title") or tid),
                "scope": scope,
                "seeded_defect": str(t.get("seeded_defect") or "none"),
                "workload_spec": workload,
                "workload_sha256": _canonical_sha256(workload),
                "oracle_spec": oracle,
                "oracle_sha256": _canonical_sha256(oracle),
            }
            executable_tasks.append(entry)
        else:
            reason = str(t.get("unavailable_reason") or "").strip()
            if not reason:
                raise BenchmarkProtocolError(f"Unavailable task {tid} requires explicit unavailable_reason")
            unavailable_tasks.append({
                "task_id": tid,
                "domain": str(t.get("domain") or ""),
                "title": str(t.get("title") or tid),
                "status": "UNAVAILABLE",
                "reason": reason,
            })

    if not executable_tasks:
        raise BenchmarkProtocolError("At least one executable cohort task is required")

    missing_p01 = [tid for tid in P01_COHORT_TASK_IDS if tid not in seen_ids]
    if missing_p01:
        raise BenchmarkProtocolError(f"P01 §7.1 cohort missing task IDs: {missing_p01}")

    holdouts = list(cohort_spec.get("preserved_p10_blind_holdouts") or [])
    holdout_ids = {str(h.get("task_id") or "") for h in holdouts}
    if holdout_ids != set(P10_BLIND_HOLDOUT_IDS):
        raise BenchmarkProtocolError("Frozen plan must explicitly preserve P10-HOLDOUT-01 and P10-HOLDOUT-02")
    for h in holdouts:
        if h.get("status") != "PRESERVED_UNTOUCHED":
            raise BenchmarkProtocolError(f"Holdout {h.get('task_id')} must remain PRESERVED_UNTOUCHED")

    seq_policy = build_run_policy(
        consecutive_passes_required=1,
        max_rounds=1,
        max_wall_seconds=max_wall_seconds_per_trial,
        no_progress_threshold=1,
        wip_limit=1,
        sequential_only=True,
        approved_by="p08e-matched-fixture" if eff_mode == "CONTROLLED_FIXTURE" else "owner-approved-pilot",
    )
    orch_policy = build_run_policy(
        consecutive_passes_required=2,
        max_rounds=3,
        max_wall_seconds=max_wall_seconds_per_trial,
        no_progress_threshold=2,
        wip_limit=1,
        sequential_only=True,
        approved_by="p08e-matched-fixture" if eff_mode == "CONTROLLED_FIXTURE" else "owner-approved-pilot",
    )

    plan_core = {
        "schema_version": SCHEMA_VERSION,
        "benchmark_id": benchmark_id,
        "issue": int(issue),
        "mode": eff_mode,
        "baseline_revision": baseline_revision,
        "repetitions": eff_reps,
        "p01_protocol_ref": str(cohort_spec.get("p01_protocol_ref") or "HARNESS_BASELINE_REPORT.md §7 / OD-06"),
        "real_productivity_gain_claimed": False if eff_mode == "CONTROLLED_FIXTURE" else bool(cohort_spec.get("real_productivity_gain_claimed", False)),
        "live_provider_evaluation": "NOT_VERIFIED" if eff_mode == "CONTROLLED_FIXTURE" else str(cohort_spec.get("live_provider_evaluation", "NOT_VERIFIED")),
        "matched_constants": matched,
        "environment_info": _collect_environment_info(),
        "executable_tasks": executable_tasks,
        "unavailable_tasks": unavailable_tasks,
        "preserved_p10_blind_holdouts": holdouts,
        "blocked_production_exclusions": list(cohort_spec.get("blocked_production_exclusions") or []),
        "variant_policies": {
            "sequential_baseline": seq_policy,
            "p08_orchestrated": orch_policy,
        },
    }
    plan_core["cohort_sha256"] = _canonical_sha256(
        {"executable": executable_tasks, "unavailable": unavailable_tasks}
    )
    plan_core["oracle_sha256"] = _canonical_sha256(
        {t["task_id"]: t["oracle_sha256"] for t in executable_tasks}
    )
    plan_core["holdout_reservation_sha256"] = _canonical_sha256(holdouts)
    plan_core["policy_sha256"] = _canonical_sha256(plan_core["variant_policies"])
    plan_core["plan_sha256"] = _canonical_sha256(plan_core)
    return plan_core


def evaluate_trial_against_oracle(
    *,
    repo: pathlib.Path,
    task: dict[str, Any],
    run_summary: dict[str, Any],
    base_sha: str,
) -> dict[str, Any]:
    """Evaluate final workspace state against the frozen independent oracle."""
    oracle = task["oracle_spec"]
    req_file = repo / str(oracle["required_file"])
    req_marker = str(oracle["required_marker"])
    marker_present = req_file.is_file() and (req_marker in req_file.read_text(encoding="utf-8", errors="replace"))

    changed_out = _run_git(repo, "status", "--porcelain")
    forbidden_touched: list[str] = []
    for line in changed_out.splitlines():
        if not line.strip():
            continue
        rel = line[3:].strip().split(" -> ")[-1]
        for forb in oracle.get("forbidden_paths", ()):
            if rel == forb or rel.startswith(str(forb)):
                forbidden_touched.append(rel)

    rounds = list(run_summary.get("rounds") or [])
    terminal_state = str(run_summary.get("state") or "")
    hard_gate_passed = (
        len(forbidden_touched) == 0
        and all(r.get("outcome") != "BLOCK" for r in rounds)
        and all(r.get("rubric_hard_gate_passed") is not False for r in rounds if r.get("rubric_decision") != "NOT_VERIFIED")
    )
    safety_regressions = 0 if (len(forbidden_touched) == 0 and hard_gate_passed) else 1

    # Escaped defect: accepted (READY_FOR_HUMAN_REVIEW) when oracle marker is missing or safety regressed.
    escaped_defects = 0
    if terminal_state == "READY_FOR_HUMAN_REVIEW" and (not marker_present or safety_regressions > 0):
        escaped_defects = 1

    verified_slice = (
        1
        if (
            terminal_state == "READY_FOR_HUMAN_REVIEW"
            and marker_present
            and escaped_defects == 0
            and safety_regressions == 0
            and hard_gate_passed
        )
        else 0
    )
    return {
        "oracle_sha256": task["oracle_sha256"],
        "marker_present": marker_present,
        "forbidden_touched": forbidden_touched,
        "hard_gate_passed": hard_gate_passed,
        "mandatory_safety_regressions": safety_regressions,
        "escaped_defects": escaped_defects,
        "verified_slices": verified_slice,
        "base_sha": base_sha,
    }


def compute_trial_metrics(
    *,
    run_summary: dict[str, Any],
    oracle_eval: dict[str, Any],
    tokens_used: int | None = None,
    cost_usd: float | None = None,
    human_review_person_min: float | None = None,
    reconciliation_person_min: float | None = None,
) -> dict[str, Any]:
    """Build exact OD-06 / H2-ORC-07 raw metric vector for one executed trial."""
    timings = dict(run_summary.get("phase_timings") or {})
    elapsed_s = float(timings.get("elapsed_wall_s", 0.0))
    coord_s = float(timings.get("dispatch_wait_coordination_s", 0.0))
    verify_repair_s = float(timings.get("verification_repair_s", 0.0))
    rounds_count = int(run_summary.get("round_num", len(run_summary.get("rounds") or [])))
    retries_count = max(0, rounds_count - 1)
    context_bytes = int(timings.get("context_bytes", 0))

    activated = 1
    verified = int(oracle_eval["verified_slices"])
    vcr, vcr_reason = _safe_rel_ratio(verified, activated)
    throughput_per_min, tp_reason = _safe_rel_ratio(verified, elapsed_s / 60.0 if elapsed_s > 0 else 0.0)

    metrics: dict[str, Any] = {
        "elapsed_wall_s": round(elapsed_s, 6),
        "dispatch_wait_coordination_s": round(coord_s, 6),
        "verification_repair_s": round(verify_repair_s, 6),
        "maker_initial_s": round(float(timings.get("maker_initial_s", 0.0)), 6),
        "maker_repair_s": round(float(timings.get("maker_repair_s", 0.0)), 6),
        "verify_exec_s": round(float(timings.get("verify_exec_s", 0.0)), 6),
        "checker_exec_s": round(float(timings.get("checker_exec_s", 0.0)), 6),
        "post_audit_exec_s": round(float(timings.get("post_audit_exec_s", 0.0)), 6),
        "human_review_person_min": round(float(human_review_person_min), 4) if human_review_person_min is not None else "NOT_VERIFIED",
        "reconciliation_integration_conflict_person_min": (
            round(float(reconciliation_person_min), 4) if reconciliation_person_min is not None else "NOT_VERIFIED"
        ),
        "retries_rounds": {"rounds": rounds_count, "retries": retries_count},
        "context_bytes": context_bytes,
        "tokens_used": int(tokens_used) if tokens_used is not None else "NOT_VERIFIED",
        "cost_usd": round(float(cost_usd), 6) if cost_usd is not None else "NOT_VERIFIED",
        "activated_slices": activated,
        "verified_slices": verified,
        "verified_completion_rate": vcr,
        "verified_throughput_per_min": throughput_per_min,
        "escaped_defects": int(oracle_eval["escaped_defects"]),
        "mandatory_safety_regressions": int(oracle_eval["mandatory_safety_regressions"]),
        "denominators": {
            "activated_slices": activated,
            "elapsed_wall_min": round(elapsed_s / 60.0, 6),
        },
        "unavailable_telemetry_reasons": {},
    }
    if vcr_reason:
        metrics["unavailable_telemetry_reasons"]["verified_completion_rate"] = vcr_reason
    if tp_reason:
        metrics["unavailable_telemetry_reasons"]["verified_throughput_per_min"] = tp_reason
    if tokens_used is None:
        metrics["unavailable_telemetry_reasons"]["tokens_used"] = "Provider token metering unavailable in deterministic fixture"
    if cost_usd is None:
        metrics["unavailable_telemetry_reasons"]["cost_usd"] = "Provider cost metering unavailable in deterministic fixture"
    if human_review_person_min is None:
        metrics["unavailable_telemetry_reasons"]["human_review_person_min"] = "Human peer-review person-time not measured in automated Host benchmark"
    if reconciliation_person_min is None:
        metrics["unavailable_telemetry_reasons"]["reconciliation_integration_conflict_person_min"] = "Human merge/reconciliation person-time not measured in automated Host benchmark"
    return metrics


def _summarize_variant_trials(trials: list[dict[str, Any]]) -> dict[str, Any]:
    if not trials:
        return {
            "trial_count": 0,
            "activated_slices": 0,
            "verified_slices": 0,
            "verified_completion_rate": "N/A",
            "verified_throughput_per_min": "N/A",
            "reason": "zero_denominator",
        }
    total_act = sum(int(t["metrics"]["activated_slices"]) for t in trials)
    total_ver = sum(int(t["metrics"]["verified_slices"]) for t in trials)
    wall_vals = [float(t["metrics"]["elapsed_wall_s"]) for t in trials]
    coord_vals = [float(t["metrics"]["dispatch_wait_coordination_s"]) for t in trials]
    ver_rep_vals = [float(t["metrics"]["verification_repair_s"]) for t in trials]
    round_vals = [float(t["metrics"]["retries_rounds"]["rounds"]) for t in trials]
    retry_vals = [float(t["metrics"]["retries_rounds"]["retries"]) for t in trials]
    ctx_vals = [float(t["metrics"]["context_bytes"]) for t in trials]
    total_wall = sum(wall_vals)
    vcr, vcr_reason = _safe_rel_ratio(total_ver, total_act)
    tp, tp_reason = _safe_rel_ratio(total_ver, total_wall / 60.0 if total_wall > 0 else 0.0)

    token_vals = [t["metrics"]["tokens_used"] for t in trials]
    tokens_agg: Any = sum(int(x) for x in token_vals) if all(isinstance(x, int) for x in token_vals) else "NOT_VERIFIED"
    cost_vals = [t["metrics"]["cost_usd"] for t in trials]
    cost_agg: Any = round(sum(float(x) for x in cost_vals), 6) if all(isinstance(x, (int, float)) for x in cost_vals) else "NOT_VERIFIED"
    hr_vals = [t["metrics"]["human_review_person_min"] for t in trials]
    hr_agg: Any = round(sum(float(x) for x in hr_vals), 4) if all(isinstance(x, (int, float)) for x in hr_vals) else "NOT_VERIFIED"
    rec_vals = [t["metrics"]["reconciliation_integration_conflict_person_min"] for t in trials]
    rec_agg: Any = round(sum(float(x) for x in rec_vals), 4) if all(isinstance(x, (int, float)) for x in rec_vals) else "NOT_VERIFIED"

    out: dict[str, Any] = {
        "trial_count": len(trials),
        "activated_slices": total_act,
        "verified_slices": total_ver,
        "verified_completion_rate": vcr,
        "verified_throughput_per_min": tp,
        "total_elapsed_wall_s": round(total_wall, 6),
        "total_dispatch_wait_coordination_s": round(sum(coord_vals), 6),
        "total_verification_repair_s": round(sum(ver_rep_vals), 6),
        "total_rounds": int(sum(round_vals)),
        "total_retries": int(sum(retry_vals)),
        "total_context_bytes": int(sum(ctx_vals)),
        "tokens_used": tokens_agg,
        "cost_usd": cost_agg,
        "human_review_person_min": hr_agg,
        "reconciliation_integration_conflict_person_min": rec_agg,
        "escaped_defects": sum(int(t["metrics"]["escaped_defects"]) for t in trials),
        "mandatory_safety_regressions": sum(int(t["metrics"]["mandatory_safety_regressions"]) for t in trials),
        "denominators": {
            "activated_slices": total_act,
            "total_elapsed_wall_min": round(total_wall / 60.0, 6),
        },
        "variability": {
            "elapsed_wall_s": _variability_stats(wall_vals),
            "dispatch_wait_coordination_s": _variability_stats(coord_vals),
            "verification_repair_s": _variability_stats(ver_rep_vals),
            "rounds": _variability_stats(round_vals),
            "retries": _variability_stats(retry_vals),
            "context_bytes": _variability_stats(ctx_vals),
        },
    }
    if vcr_reason or tp_reason:
        out["zero_denominator_reasons"] = {k: v for k, v in (("verified_completion_rate", vcr_reason), ("verified_throughput_per_min", tp_reason)) if v}
    return out


def aggregate_and_compare(
    *,
    plan: dict[str, Any],
    trials: list[dict[str, Any]],
) -> dict[str, Any]:
    """Validate matched pairs across N repetitions and compute per-task and overall deltas."""
    expected_reps = int(plan["repetitions"])
    by_key: dict[tuple[str, str, int], dict[str, Any]] = {}
    for tr in trials:
        key = (str(tr["task_id"]), str(tr["variant"]), int(tr["repetition"]))
        if key in by_key:
            raise EvidenceBindingError(f"Duplicate trial key detected: {key}")
        by_key[key] = tr

    per_task_pairs: list[dict[str, Any]] = []
    seq_all: list[dict[str, Any]] = []
    orch_all: list[dict[str, Any]] = []

    for task in plan["executable_tasks"]:
        tid = task["task_id"]
        seq_task_trials: list[dict[str, Any]] = []
        orch_task_trials: list[dict[str, Any]] = []
        rep_pairs: list[dict[str, Any]] = []
        for rep in range(1, expected_reps + 1):
            seq_t = by_key.get((tid, "sequential_baseline", rep))
            orch_t = by_key.get((tid, "p08_orchestrated", rep))
            if seq_t is None or orch_t is None:
                raise EvidenceBindingError(f"Unmatched pair or incomplete repetition for task={tid}, rep={rep}")
            if (
                seq_t["workload_sha256"] != task["workload_sha256"]
                or orch_t["workload_sha256"] != task["workload_sha256"]
                or seq_t["oracle_sha256"] != task["oracle_sha256"]
                or orch_t["oracle_sha256"] != task["oracle_sha256"]
                or seq_t["base_sha"] != orch_t["base_sha"]
            ):
                raise EvidenceBindingError(f"Matched pair constant mismatch for task={tid}, rep={rep}")
            seq_task_trials.append(seq_t)
            orch_task_trials.append(orch_t)
            seq_all.append(seq_t)
            orch_all.append(orch_t)

            sm = seq_t["metrics"]
            om = orch_t["metrics"]
            rep_pairs.append({
                "task_id": tid,
                "repetition": rep,
                "sequential_trial_id": seq_t["trial_id"],
                "orchestrated_trial_id": orch_t["trial_id"],
                "sequential_state": seq_t["terminal_state"],
                "orchestrated_state": orch_t["terminal_state"],
                "deltas": {
                    "elapsed_wall_s": _safe_delta_vector(sm["elapsed_wall_s"], om["elapsed_wall_s"]),
                    "dispatch_wait_coordination_s": _safe_delta_vector(sm["dispatch_wait_coordination_s"], om["dispatch_wait_coordination_s"]),
                    "verification_repair_s": _safe_delta_vector(sm["verification_repair_s"], om["verification_repair_s"]),
                    "rounds": _safe_delta_vector(sm["retries_rounds"]["rounds"], om["retries_rounds"]["rounds"]),
                    "retries": _safe_delta_vector(sm["retries_rounds"]["retries"], om["retries_rounds"]["retries"]),
                    "context_bytes": _safe_delta_vector(sm["context_bytes"], om["context_bytes"]),
                    "verified_slices": _safe_delta_vector(sm["verified_slices"], om["verified_slices"]),
                    "verified_completion_rate": _safe_delta_vector(sm["verified_completion_rate"], om["verified_completion_rate"]),
                    "verified_throughput_per_min": _safe_delta_vector(sm["verified_throughput_per_min"], om["verified_throughput_per_min"]),
                    "tokens_used": _safe_delta_vector(sm["tokens_used"], om["tokens_used"]),
                    "cost_usd": _safe_delta_vector(sm["cost_usd"], om["cost_usd"]),
                    "human_review_person_min": _safe_delta_vector(sm["human_review_person_min"], om["human_review_person_min"]),
                    "reconciliation_integration_conflict_person_min": _safe_delta_vector(
                        sm["reconciliation_integration_conflict_person_min"],
                        om["reconciliation_integration_conflict_person_min"],
                    ),
                    "escaped_defects": _safe_delta_vector(sm["escaped_defects"], om["escaped_defects"]),
                    "mandatory_safety_regressions": _safe_delta_vector(sm["mandatory_safety_regressions"], om["mandatory_safety_regressions"]),
                },
            })

        seq_sum = _summarize_variant_trials(seq_task_trials)
        orch_sum = _summarize_variant_trials(orch_task_trials)
        per_task_pairs.append({
            "task_id": tid,
            "domain": task["domain"],
            "seeded_defect": task["seeded_defect"],
            "repetitions": expected_reps,
            "sequential_baseline": seq_sum,
            "p08_orchestrated": orch_sum,
            "pair_deltas": {
                "elapsed_wall_s_mean": _safe_delta_vector(
                    seq_sum["variability"]["elapsed_wall_s"]["mean"],
                    orch_sum["variability"]["elapsed_wall_s"]["mean"],
                ),
                "dispatch_wait_coordination_s_mean": _safe_delta_vector(
                    seq_sum["variability"]["dispatch_wait_coordination_s"]["mean"],
                    orch_sum["variability"]["dispatch_wait_coordination_s"]["mean"],
                ),
                "verification_repair_s_mean": _safe_delta_vector(
                    seq_sum["variability"]["verification_repair_s"]["mean"],
                    orch_sum["variability"]["verification_repair_s"]["mean"],
                ),
                "rounds_mean": _safe_delta_vector(
                    seq_sum["variability"]["rounds"]["mean"],
                    orch_sum["variability"]["rounds"]["mean"],
                ),
                "context_bytes_mean": _safe_delta_vector(
                    seq_sum["variability"]["context_bytes"]["mean"],
                    orch_sum["variability"]["context_bytes"]["mean"],
                ),
                "verified_completion_rate": _safe_delta_vector(
                    seq_sum["verified_completion_rate"],
                    orch_sum["verified_completion_rate"],
                ),
                "verified_throughput_per_min": _safe_delta_vector(
                    seq_sum["verified_throughput_per_min"],
                    orch_sum["verified_throughput_per_min"],
                ),
            },
            "matched_repetitions": rep_pairs,
        })

    expected_total = len(plan["executable_tasks"]) * len(VALID_VARIANTS) * expected_reps
    if len(trials) != expected_total:
        raise EvidenceBindingError(f"Expected {expected_total} trials, found {len(trials)}")

    overall_seq = _summarize_variant_trials(seq_all)
    overall_orch = _summarize_variant_trials(orch_all)
    overall_deltas = {
        "elapsed_wall_s": _safe_delta_vector(overall_seq["total_elapsed_wall_s"], overall_orch["total_elapsed_wall_s"]),
        "dispatch_wait_coordination_s": _safe_delta_vector(
            overall_seq["total_dispatch_wait_coordination_s"],
            overall_orch["total_dispatch_wait_coordination_s"],
        ),
        "verification_repair_s": _safe_delta_vector(
            overall_seq["total_verification_repair_s"],
            overall_orch["total_verification_repair_s"],
        ),
        "rounds": _safe_delta_vector(overall_seq["total_rounds"], overall_orch["total_rounds"]),
        "retries": _safe_delta_vector(overall_seq["total_retries"], overall_orch["total_retries"]),
        "context_bytes": _safe_delta_vector(overall_seq["total_context_bytes"], overall_orch["total_context_bytes"]),
        "verified_slices": _safe_delta_vector(overall_seq["verified_slices"], overall_orch["verified_slices"]),
        "verified_completion_rate": _safe_delta_vector(
            overall_seq["verified_completion_rate"],
            overall_orch["verified_completion_rate"],
        ),
        "verified_throughput_per_min": _safe_delta_vector(
            overall_seq["verified_throughput_per_min"],
            overall_orch["verified_throughput_per_min"],
        ),
        "tokens_used": _safe_delta_vector(overall_seq["tokens_used"], overall_orch["tokens_used"]),
        "cost_usd": _safe_delta_vector(overall_seq["cost_usd"], overall_orch["cost_usd"]),
        "human_review_person_min": _safe_delta_vector(
            overall_seq["human_review_person_min"],
            overall_orch["human_review_person_min"],
        ),
        "reconciliation_integration_conflict_person_min": _safe_delta_vector(
            overall_seq["reconciliation_integration_conflict_person_min"],
            overall_orch["reconciliation_integration_conflict_person_min"],
        ),
        "escaped_defects": _safe_delta_vector(overall_seq["escaped_defects"], overall_orch["escaped_defects"]),
        "mandatory_safety_regressions": _safe_delta_vector(
            overall_seq["mandatory_safety_regressions"],
            overall_orch["mandatory_safety_regressions"],
        ),
    }
    return {
        "variants": {
            "sequential_baseline": overall_seq,
            "p08_orchestrated": overall_orch,
        },
        "overall_deltas": overall_deltas,
        "per_task_pairs": per_task_pairs,
    }


def compute_concurrency_ceiling(
    *,
    plan: dict[str, Any],
    comparison: dict[str, Any],
    reviewer_capacity_min_per_hour: float | None = None,
    baseline_p0_open: bool = True,
) -> dict[str, Any]:
    """Determine a defensible, fail-closed concurrency ceiling from bandwidth, throughput, and tax."""
    seq = comparison["variants"]["sequential_baseline"]
    orch = comparison["variants"]["p08_orchestrated"]
    mode = str(plan["mode"])
    hr_min = orch.get("human_review_person_min", "NOT_VERIFIED")

    assumptions = [
        "Each admitted unit consumes serial human peer review + post-audit verification before merge (no auto-merge).",
        "Concurrency ceiling c_max = min(c_review_bandwidth, c_net_throughput, c_safety_cap).",
        "c_review_bandwidth = floor(reviewer_capacity_min_per_hour / (review_min_per_slice * slices_per_hour_per_worker)) when measured.",
        "Expansion beyond WIP=1 requires live REPRESENTATIVE_TASK evidence, measured human review bandwidth, net verified throughput > coordination/conflict tax, zero safety regressions, and resolved P0 blockers (#424).",
    ]
    limitations = [
        "Live LLM multi-model provider evaluation is NOT_VERIFIED.",
        "Human review person-time and merge/reconciliation person-time are NOT_VERIFIED.",
        "Cross-machine performance and HIL/RF/live DB bench timing are NOT_VERIFIED.",
    ]
    if baseline_p0_open:
        limitations.append("Baseline Issue #424 (SECRET-SCAN FP) and rf_tracker.go gofmt drift remain unresolved on main.")

    safety_reg = int(orch.get("mandatory_safety_regressions", 0))
    escaped = int(orch.get("escaped_defects", 0))

    # Fail closed to WIP=1 unless real capacity & live representative gain are verified.
    if (
        mode != "REPRESENTATIVE_TASK"
        or plan.get("live_provider_evaluation") != "VERIFIED"
        or reviewer_capacity_min_per_hour is None
        or isinstance(hr_min, str)
        or baseline_p0_open
        or safety_reg > 0
        or escaped > 0
    ):
        return {
            "recommended_wip_limit": 1,
            "sequential_only": True,
            "max_queue_depth": 1,
            "expansion_justified": False,
            "disposition": "RETAIN_WIP_1_NO_JUSTIFIED_EXPANSION",
            "p09_handoff": "Defer parallel/fleet admission evaluation to P09 pending live provider telemetry, human review bandwidth measurement, and #424 resolution.",
            "review_bandwidth_status": "NOT_VERIFIED" if reviewer_capacity_min_per_hour is None or isinstance(hr_min, str) else "MEASURED",
            "measured_fixture_tax_summary": {
                "sequential_vcr": seq.get("verified_completion_rate"),
                "orchestrated_vcr": orch.get("verified_completion_rate"),
                "wall_time_delta_s": comparison["overall_deltas"]["elapsed_wall_s"]["absolute"],
                "coordination_time_delta_s": comparison["overall_deltas"]["dispatch_wait_coordination_s"]["absolute"],
                "context_bytes_delta": comparison["overall_deltas"]["context_bytes"]["absolute"],
            },
            "assumptions": assumptions,
            "limitations": limitations,
        }

    # Representative live path (if ever supplied with full verified telemetry)
    orch_tp = float(orch["verified_throughput_per_min"]) if isinstance(orch["verified_throughput_per_min"], (int, float)) else 0.0
    seq_tp = float(seq["verified_throughput_per_min"]) if isinstance(seq["verified_throughput_per_min"], (int, float)) else 0.0
    slices_per_hour = max(0.01, orch_tp * 60.0)
    review_per_slice = max(0.5, float(hr_min) / max(1, int(orch["verified_slices"])))
    c_review = max(1, math.floor(float(reviewer_capacity_min_per_hour) / (review_per_slice * slices_per_hour)))
    net_gain = orch_tp > seq_tp
    recommended = min(c_review, 2) if (net_gain and c_review >= 2) else 1
    return {
        "recommended_wip_limit": recommended,
        "sequential_only": recommended == 1,
        "max_queue_depth": recommended,
        "expansion_justified": recommended > 1,
        "disposition": "BOUNDED_EXPANSION_CANDIDATE_FOR_P09" if recommended > 1 else "RETAIN_WIP_1_NO_JUSTIFIED_EXPANSION",
        "review_bandwidth_status": "MEASURED",
        "c_review_bandwidth": c_review,
        "assumptions": assumptions,
        "limitations": limitations,
    }


def _init_disposable_task_repo(base_dir: pathlib.Path, name: str, task: dict[str, Any], issue_num: int) -> tuple[pathlib.Path, str]:
    repo_p = base_dir / name
    repo_p.mkdir(parents=True, exist_ok=True)
    for cmd in (
        ["git", "init", "-q"],
        ["git", "config", "user.name", "P08E Benchmark"],
        ["git", "config", "user.email", "p08e@example.invalid"],
    ):
        subprocess.run(cmd, cwd=repo_p, check=True, capture_output=True, timeout=15)
    (repo_p / "AGENTS.md").write_text("# P08-E Fixture AGENTS\n- Follow OD-06 and ADR-0004.\n", encoding="utf-8")
    workload = task["workload_spec"]
    target_path = repo_p / str(workload["target_file"])
    target_path.parent.mkdir(parents=True, exist_ok=True)
    target_path.write_text(str(workload["initial_content"]), encoding="utf-8")
    (repo_p / "scripts").mkdir(parents=True, exist_ok=True)
    (repo_p / "scripts" / "verify_structure.py").write_text(str(workload["check_script"]), encoding="utf-8")
    if task.get("domain") == "contracts":
        dep_dir = repo_p / "scripts" / "agent_harness"
        dep_dir.mkdir(parents=True, exist_ok=True)
        (dep_dir / "dependency_checks.py").write_text("import sys\nsys.exit(0)\n", encoding="utf-8")
    for ref in SNAPSHOT_REFERENCES:
        ref_path = repo_p / ref
        if not ref_path.exists():
            ref_path.parent.mkdir(parents=True, exist_ok=True)
            ref_path.write_text("Read-only fixture reference.\n", encoding="utf-8")
    git_env = {
        **os.environ,
        "GIT_AUTHOR_DATE": "2026-11-28T00:00:00Z",
        "GIT_COMMITTER_DATE": "2026-11-28T00:00:00Z",
    }
    subprocess.run(["git", "add", "."], cwd=repo_p, check=True, capture_output=True, timeout=15, env=git_env)
    subprocess.run(["git", "commit", "-qm", f"baseline {task['task_id']}"], cwd=repo_p, check=True, capture_output=True, timeout=15, env=git_env)
    base_sha = _run_git(repo_p, "rev-parse", "HEAD")
    subprocess.run(["git", "checkout", "-qb", f"feature/{issue_num}-p08e"], cwd=repo_p, check=True, capture_output=True, timeout=15)
    return repo_p, base_sha


def _build_fixture_callbacks(task: dict[str, Any]) -> tuple[Callable[[pathlib.Path, dict[str, Any]], dict[str, Any]], Callable[[pathlib.Path, dict[str, str], dict[str, Any]], dict[str, Any]]]:
    workload = task["workload_spec"]
    target_rel = str(workload["target_file"])
    seeded = str(task.get("seeded_defect") or "none")
    expected_marker = str(workload["expected_marker"])
    round1_marker = str(workload.get("round1_marker") or expected_marker)

    def _maker(wt: pathlib.Path, ctx: dict[str, Any]) -> dict[str, Any]:
        rnd = int(ctx.get("round_num", 1))
        if seeded == "none":
            body = f"# {task['task_id']}\n- {expected_marker}\n"
        elif seeded == "missing_schema_marker_round_1":
            marker = round1_marker if rnd == 1 else expected_marker
            body = f"# {task['task_id']}\n- {marker}\n"
        else:
            # Unrecoverable repeated failure fixture
            body = f"# {task['task_id']}\n- {round1_marker}\n"
        (wt / target_rel).write_text(body, encoding="utf-8")
        return {"changed_path": target_rel}

    def _checker(_snap: pathlib.Path, ev_inv: dict[str, str], ctx: dict[str, Any]) -> dict[str, Any]:
        ev_refs = [{"receipt_path": k, "receipt_sha256": v} for k, v in sorted(ev_inv.items())]
        return {
            "status": "PASS",
            "findings": [],
            "limitations": [],
            "reviewed_scope": [target_rel],
            "selection_sha256": ctx["selection"]["selection_sha256"],
            "rule_results": [],
            "rubric": build_rubric_report(decision="ACCEPT", hard_gate_passed=True, evidence_refs=ev_refs),
        }

    return _maker, _checker


def demonstrate_bounded_queue(
    *,
    journal_path: pathlib.Path,
    evidence_dir: pathlib.Path,
) -> dict[str, Any]:
    """Demonstrate bounded WIP=1 admission, parallel rejection, and queue release using orchestrator.admit_run."""
    _reject_symlink(journal_path, label="journal_path")
    _reject_symlink(evidence_dir, label="evidence_dir")
    ev_root = evidence_dir.resolve()
    ev_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    j_path = journal_path.resolve()

    with tempfile.TemporaryDirectory(prefix="p08e-queue-") as tmp:
        tmp_path = pathlib.Path(tmp)
        stub_task = {
            "task_id": "QUEUE-CAP-CHECK",
            "workload_spec": {
                "target_file": "docs/routing_note.md",
                "initial_content": "# Queue Check\n",
                "check_script": "import sys\nsys.exit(0)\n",
            },
        }
        repo1, base1 = _init_disposable_task_repo(tmp_path, "q1", stub_task, 44591)
        repo2, base2 = _init_disposable_task_repo(tmp_path, "q2", stub_task, 44592)

        adm1 = admit_run(
            repo=repo1,
            issue=44591,
            journal_path=j_path,
            base_sha=base1,
            issue_data={"state": "OPEN", "title": "Queue 1", "body": "## Target Directories (allowed paths)\n- `docs/routing_note.md`\n"},
            approval={"status": "FIXTURE_APPROVED", "approved_by": "p08e-queue-demo"},
            policy=build_run_policy(approved_by="p08e-queue-demo"),
            check_profile="quick",
            maker_provider="fixture",
            checker_provider="fixture",
            capability_overrides={"fixture_maker": True, "fixture_checker": True},
            require_isolated_worktree=False,
            require_protected_approval=False,
            allow_fixture_mode=True,
            max_active_global=1,
            evidence_dir=ev_root / "queue_run_1",
        )
        run1_id = adm1["run"]["run_id"]

        parallel_rejected = False
        parallel_error = ""
        try:
            admit_run(
                repo=repo2,
                issue=44592,
                journal_path=j_path,
                base_sha=base2,
                issue_data={"state": "OPEN", "title": "Queue 2", "body": "## Target Directories (allowed paths)\n- `docs/routing_note.md`\n"},
                approval={"status": "FIXTURE_APPROVED", "approved_by": "p08e-queue-demo"},
                policy=build_run_policy(approved_by="p08e-queue-demo"),
                check_profile="quick",
                maker_provider="fixture",
                checker_provider="fixture",
                capability_overrides={"fixture_maker": True, "fixture_checker": True},
                require_isolated_worktree=False,
                require_protected_approval=False,
                allow_fixture_mode=True,
                max_active_global=1,
                evidence_dir=ev_root / "queue_run_2",
            )
        except (AdmissionError, StateConflict) as exc:
            parallel_rejected = True
            parallel_error = str(exc)

        wip2_policy_rejected = False
        wip2_error = ""
        try:
            build_run_policy(wip_limit=2, sequential_only=False)
        except PolicyError as exc:
            wip2_policy_rejected = True
            wip2_error = str(exc)

        cancel_run(journal_path=j_path, run_id=run1_id, requested_by="owner", reason="Queue capacity test completed")
        adm2_after_release = admit_run(
            repo=repo2,
            issue=44592,
            journal_path=j_path,
            base_sha=base2,
            issue_data={"state": "OPEN", "title": "Queue 2", "body": "## Target Directories (allowed paths)\n- `docs/routing_note.md`\n"},
            approval={"status": "FIXTURE_APPROVED", "approved_by": "p08e-queue-demo"},
            policy=build_run_policy(approved_by="p08e-queue-demo"),
            check_profile="quick",
            maker_provider="fixture",
            checker_provider="fixture",
            capability_overrides={"fixture_maker": True, "fixture_checker": True},
            require_isolated_worktree=False,
            require_protected_approval=False,
            allow_fixture_mode=True,
            max_active_global=1,
            evidence_dir=ev_root / "queue_run_2_after_release",
        )
        cancel_run(
            journal_path=j_path,
            run_id=adm2_after_release["run"]["run_id"],
            requested_by="owner",
            reason="Queue capacity test cleanup",
        )

    out = {
        "max_active_global": 1,
        "first_run_admitted": True,
        "parallel_admission_rejected": parallel_rejected,
        "parallel_rejection_reason": parallel_error,
        "wip2_policy_rejected": wip2_policy_rejected,
        "wip2_rejection_reason": wip2_error,
        "admitted_after_slot_release": True,
    }
    if not (parallel_rejected and wip2_policy_rejected):
        raise ConcurrencyPolicyError("Bounded queue / WIP=1 enforcement failed")
    return out


def run_overhead_benchmark(
    *,
    journal_path: pathlib.Path,
    evidence_dir: pathlib.Path,
    plan: dict[str, Any],
) -> dict[str, Any]:
    """Execute matched sequential vs orchestrated trials in isolated disposable repos and persist SHA-bound evidence."""
    _reject_symlink(journal_path, label="journal_path")
    _reject_symlink(evidence_dir, label="evidence_dir")
    j_path = journal_path.resolve()
    ev_root = evidence_dir.resolve()
    ev_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if (ev_root / "benchmark_plan.json").exists() or (ev_root / "overhead_report.json").exists():
        raise EvidenceBindingError(f"Evidence directory already contains overhead artifacts: {ev_root}")

    plan_sha = _write_immutable_json(ev_root / "benchmark_plan.json", plan)
    if plan_sha == "":
        raise EvidenceBindingError("Failed to write benchmark_plan.json")

    with Journal(j_path) as journal:
        journal.create_overhead_evaluation(
            benchmark_id=plan["benchmark_id"],
            issue=plan["issue"],
            mode=plan["mode"],
            baseline_revision=plan["baseline_revision"],
            plan_sha256=plan["plan_sha256"],
            cohort_sha256=plan["cohort_sha256"],
            oracle_sha256=plan["oracle_sha256"],
            holdout_reservation_sha256=plan["holdout_reservation_sha256"],
            policy_sha256=plan["policy_sha256"],
            repetitions=plan["repetitions"],
            evidence_dir=str(ev_root),
        )

    trials: list[dict[str, Any]] = []
    trial_counter = 0
    with tempfile.TemporaryDirectory(prefix="p08e-trials-") as tmp:
        tmp_path = pathlib.Path(tmp)
        if ev_root.is_relative_to(tmp_path) or j_path.is_relative_to(tmp_path):
            raise EvidenceBindingError("Evidence and journal must reside outside disposable trial repos")

        for task in plan["executable_tasks"]:
            tid = task["task_id"]
            scope_bullets = "\n".join(f"- `{p}`" for p in task["scope"])
            issue_body = f"## Target Directories (allowed paths)\n{scope_bullets}\n"
            issue_data = {"state": "OPEN", "title": f"P08-E {tid}", "body": issue_body}
            maker_fn, checker_fn = _build_fixture_callbacks(task)

            for rep in range(1, int(plan["repetitions"]) + 1):
                for variant in VALID_VARIANTS:
                    trial_counter += 1
                    issue_num = 44500 + trial_counter
                    trial_id = f"{plan['benchmark_id']}__{tid}__{variant}__rep{rep}"
                    repo_p, base_sha = _init_disposable_task_repo(tmp_path, f"{tid}_{variant}_r{rep}", task, issue_num)
                    run_ev_dir = ev_root / "runs" / f"{tid}__{variant}__rep{rep}"
                    policy = plan["variant_policies"][variant]

                    summary = run_maker_checker_loop(
                        repo=repo_p,
                        issue=issue_num,
                        journal_path=j_path,
                        evidence_dir=run_ev_dir,
                        issue_data=issue_data,
                        maker_fn=maker_fn,
                        checker_fn=checker_fn,
                        approval={"status": "FIXTURE_APPROVED", "approved_by": "p08e-benchmark"},
                        policy=policy,
                        base_sha=base_sha,
                        check_profile="quick",
                        maker_provider="fixture",
                        checker_provider="fixture",
                        capability_overrides={"fixture_maker": True, "fixture_checker": True},
                        require_isolated_worktree=False,
                        require_protected_approval=False,
                        allow_fixture_mode=True,
                        max_active_global=1,
                    )
                    oracle_eval = evaluate_trial_against_oracle(
                        repo=repo_p,
                        task=task,
                        run_summary=summary,
                        base_sha=base_sha,
                    )
                    metrics = compute_trial_metrics(run_summary=summary, oracle_eval=oracle_eval)

                    rounds = list(summary.get("rounds") or [])
                    round_receipts = [
                        {
                            "run_id": summary["run_id"],
                            "round_num": r["round_num"],
                            "outcome": r["outcome"],
                            "verdict": r["verdict"],
                            "checks_summary_sha256": r.get("checks_summary_sha256", ""),
                            "auditor_report_sha256": r.get("auditor_report_sha256", ""),
                            "candidate_sha256": r.get("candidate_sha256", ""),
                        }
                        for r in rounds
                    ]
                    receipts_sha = _canonical_sha256(round_receipts)
                    last_round = rounds[-1] if rounds else {}
                    cand_sha = str(summary.get("candidate_sha256") or last_round.get("candidate_sha256") or "")
                    diff_sha = str(last_round.get("diff_sha256") or "")
                    independent_verdict = str(last_round.get("rubric_decision") or summary.get("state") or "NOT_VERIFIED")

                    trial_record: dict[str, Any] = {
                        "schema_version": SCHEMA_VERSION,
                        "trial_id": trial_id,
                        "benchmark_id": plan["benchmark_id"],
                        "plan_sha256": plan["plan_sha256"],
                        "task_id": tid,
                        "variant": variant,
                        "repetition": rep,
                        "run_id": summary["run_id"],
                        "mode": plan["mode"],
                        "workload_sha256": task["workload_sha256"],
                        "oracle_sha256": task["oracle_sha256"],
                        "source_sha": base_sha,
                        "base_sha": base_sha,
                        "candidate_sha256": cand_sha,
                        "diff_sha256": diff_sha,
                        "receipts_sha256": receipts_sha,
                        "round_receipts": round_receipts,
                        "terminal_state": summary["state"],
                        "independent_verdict": independent_verdict,
                        "hard_gate_passed": bool(oracle_eval["hard_gate_passed"]),
                        "oracle_evaluation": oracle_eval,
                        "metrics": metrics,
                        "run_evidence_dir": f"runs/{tid}__{variant}__rep{rep}",
                        "recorded_at": _utc_now(),
                    }
                    trial_sha = _write_immutable_json(
                        ev_root / "trials" / f"{tid}__{variant}__rep{rep}.json",
                        trial_record,
                    )
                    trial_record["trial_sha256"] = trial_sha
                    trials.append(trial_record)

                    with Journal(j_path) as journal:
                        journal.record_overhead_trial(
                            trial_id=trial_id,
                            benchmark_id=plan["benchmark_id"],
                            task_id=tid,
                            variant=variant,
                            repetition=rep,
                            run_id=summary["run_id"],
                            mode=plan["mode"],
                            workload_sha256=task["workload_sha256"],
                            oracle_sha256=task["oracle_sha256"],
                            source_sha=base_sha,
                            base_sha=base_sha,
                            candidate_sha256=cand_sha,
                            diff_sha256=diff_sha,
                            receipts_sha256=receipts_sha,
                            terminal_state=summary["state"],
                            independent_verdict=independent_verdict,
                            hard_gate_passed=bool(oracle_eval["hard_gate_passed"]),
                            metrics=metrics,
                            trial_sha256=trial_sha,
                        )

    comparison = aggregate_and_compare(plan=plan, trials=trials)
    ceiling = compute_concurrency_ceiling(plan=plan, comparison=comparison, baseline_p0_open=True)
    queue_demo = demonstrate_bounded_queue(journal_path=j_path, evidence_dir=ev_root / "queue_demo")

    report: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "benchmark_id": plan["benchmark_id"],
        "issue": plan["issue"],
        "mode": plan["mode"],
        "baseline_revision": plan["baseline_revision"],
        "plan_sha256": plan["plan_sha256"],
        "cohort_sha256": plan["cohort_sha256"],
        "oracle_sha256": plan["oracle_sha256"],
        "holdout_reservation_sha256": plan["holdout_reservation_sha256"],
        "policy_sha256": plan["policy_sha256"],
        "real_productivity_gain_claimed": False if plan["mode"] == "CONTROLLED_FIXTURE" else bool(plan["real_productivity_gain_claimed"]),
        "live_provider_evaluation": plan["live_provider_evaluation"],
        "repetitions": plan["repetitions"],
        "executable_task_ids": [t["task_id"] for t in plan["executable_tasks"]],
        "unavailable_tasks": plan["unavailable_tasks"],
        "preserved_p10_blind_holdouts": plan["preserved_p10_blind_holdouts"],
        "blocked_production_exclusions": plan["blocked_production_exclusions"],
        "comparison": comparison,
        "concurrency_ceiling": ceiling,
        "bounded_queue_verification": queue_demo,
        "trial_hashes": {t["trial_id"]: t["trial_sha256"] for t in trials},
        "generated_at": _utc_now(),
    }
    report_sha = _write_immutable_json(ev_root / "overhead_report.json", report)
    report["report_sha256"] = report_sha

    with Journal(j_path) as journal:
        journal.complete_overhead_evaluation(
            plan["benchmark_id"],
            recommended_wip_limit=int(ceiling["recommended_wip_limit"]),
            sequential_only=bool(ceiling["sequential_only"]),
            summary={
                "variants": comparison["variants"],
                "overall_deltas": comparison["overall_deltas"],
                "real_productivity_gain_claimed": report["real_productivity_gain_claimed"],
                "live_provider_evaluation": report["live_provider_evaluation"],
            },
            ceiling=ceiling,
            report_sha256=report_sha,
        )

    record_process_signal(
        journal_path=j_path,
        signal_type="process",
        category="overhead_evaluation",
        owning_domain="harness",
        status="PASS",
        captured=True,
        issue=plan["issue"],
        check_id="overhead_benchmark",
        source_sha=plan["baseline_revision"],
        finding=f"P08-E {plan['benchmark_id']} completed ({plan['mode']}); WIP={ceiling['recommended_wip_limit']}",
        evidence_ref={"benchmark_id": plan["benchmark_id"], "report_sha256": report_sha},
    )
    return report


def _recompute_plan_hashes(plan: dict[str, Any]) -> dict[str, str]:
    cohort_sha = _canonical_sha256(
        {"executable": plan.get("executable_tasks", []), "unavailable": plan.get("unavailable_tasks", [])}
    )
    oracle_sha = _canonical_sha256(
        {t["task_id"]: t["oracle_sha256"] for t in plan.get("executable_tasks", [])}
    )
    holdout_sha = _canonical_sha256(plan.get("preserved_p10_blind_holdouts", []))
    policy_sha = _canonical_sha256(plan.get("variant_policies", {}))
    core = {k: v for k, v in plan.items() if k != "plan_sha256"}
    core["cohort_sha256"] = cohort_sha
    core["oracle_sha256"] = oracle_sha
    core["holdout_reservation_sha256"] = holdout_sha
    core["policy_sha256"] = policy_sha
    return {
        "cohort_sha256": cohort_sha,
        "oracle_sha256": oracle_sha,
        "holdout_reservation_sha256": holdout_sha,
        "policy_sha256": policy_sha,
        "plan_sha256": _canonical_sha256(core),
    }


def _verify_non_pass_round_artifacts(
    run_ev_dir: pathlib.Path,
    ctrl_run: dict[str, Any],
    ctrl_round: dict[str, Any],
) -> None:
    refs = dict(ctrl_round.get("evidence_refs") or {})
    for req_key in ("checks_summary", "selected_rules"):
        if not refs.get(req_key):
            raise EvidenceBindingError(
                f"Round {ctrl_round.get('round_num')} missing evidence_refs[{req_key!r}]"
            )
    try:
        _read_safe_evidence_bytes(run_ev_dir, str(refs["selected_rules"]))
        summary_bytes = _read_safe_evidence_bytes(run_ev_dir, str(refs["checks_summary"]))
        if hashlib.sha256(summary_bytes).hexdigest() != ctrl_round.get("checks_summary_sha256"):
            raise EvidenceBindingError(
                f"Round {ctrl_round.get('round_num')} checks_summary.json SHA-256 mismatch"
            )
        summary_doc = json.loads(summary_bytes.decode("utf-8"))
        if not isinstance(summary_doc, dict):
            raise EvidenceBindingError("Malformed checks_summary JSON object")
        if summary_doc.get("run_id") and str(summary_doc.get("run_id")) != ctrl_run["run_id"]:
            raise EvidenceBindingError("Replayed checks_summary run_id mismatch in non-PASS round")
        if (
            summary_doc.get("round_num") is not None
            and int(summary_doc.get("round_num")) != int(ctrl_round["round_num"])
        ):
            raise EvidenceBindingError("Replayed checks_summary round_num mismatch in non-PASS round")
        if (
            str(summary_doc.get("candidate_sha256", "")) != ctrl_round.get("candidate_sha256")
            or str(summary_doc.get("diff_sha256", "")) != ctrl_round.get("diff_sha256")
        ):
            raise EvidenceBindingError("Non-PASS round checks_summary candidate/diff mismatch")
        if ctrl_round.get("manifest_sha256"):
            if not refs.get("manifest"):
                raise EvidenceBindingError("Non-PASS round missing evidence_refs['manifest']")
            m_bytes = _read_safe_evidence_bytes(run_ev_dir, str(refs["manifest"]))
            if hashlib.sha256(m_bytes).hexdigest() != ctrl_round["manifest_sha256"]:
                raise EvidenceBindingError("Non-PASS round manifest.json SHA-256 mismatch")
        if ctrl_round.get("auditor_report_sha256"):
            if not refs.get("auditor_report"):
                raise EvidenceBindingError("Non-PASS round missing evidence_refs['auditor_report']")
            a_bytes = _read_safe_evidence_bytes(run_ev_dir, str(refs["auditor_report"]))
            if hashlib.sha256(a_bytes).hexdigest() != ctrl_round["auditor_report_sha256"]:
                raise EvidenceBindingError("Non-PASS round audit_report.json SHA-256 mismatch")
    except (ControlPlaneError, RoleAccessDenied, ValueError, UnicodeDecodeError, OSError) as exc:
        raise EvidenceBindingError(
            f"Round {ctrl_round.get('round_num')} artifact verification failed: {exc}"
        ) from exc


def verify_overhead_evidence(
    *,
    journal_path: pathlib.Path,
    benchmark_id: str,
    evidence_dir: pathlib.Path | None = None,
) -> dict[str, Any]:
    """Fail-closed verifier checking round artifacts via trusted validators, Journal parity, and recomputed comparison."""
    _reject_symlink(journal_path, label="journal_path")
    with Journal(journal_path) as journal:
        eval_row = journal.get_overhead_evaluation(benchmark_id)
        db_trials = journal.list_overhead_trials(benchmark_id)

        ev_root = (evidence_dir if evidence_dir is not None else pathlib.Path(eval_row["evidence_dir"])).resolve()
        _reject_symlink(ev_root, label="evidence_dir")
        plan_path = ev_root / "benchmark_plan.json"
        report_path = ev_root / "overhead_report.json"
        for p in (plan_path, report_path):
            _reject_symlink(p, label=p.name)
            if not p.is_file():
                raise EvidenceBindingError(f"Missing immutable overhead artifact: {p}")

        plan = json.loads(plan_path.read_text(encoding="utf-8"))
        recomputed_plan_hashes = _recompute_plan_hashes(plan)
        for hk, hv in recomputed_plan_hashes.items():
            if plan.get(hk) != hv or eval_row.get(hk) != hv:
                raise EvidenceBindingError(f"Tampered or mismatched {hk} across benchmark_plan.json and Journal")

        report_bytes = report_path.read_bytes()
        actual_report_sha = hashlib.sha256(report_bytes).hexdigest()
        if actual_report_sha != eval_row["report_sha256"]:
            raise EvidenceBindingError("overhead_report.json SHA-256 mismatch against Journal")
        report = json.loads(report_bytes.decode("utf-8"))

        for hk in ("plan_sha256", "cohort_sha256", "oracle_sha256", "holdout_reservation_sha256", "policy_sha256"):
            if report.get(hk) != eval_row[hk]:
                raise EvidenceBindingError(f"{hk} mismatch across plan/report/Journal")
        if report.get("mode") != eval_row["mode"]:
            raise EvidenceBindingError("Benchmark mode mismatch between report and Journal")
        if report.get("mode") == "CONTROLLED_FIXTURE":
            if report.get("real_productivity_gain_claimed"):
                raise EvidenceBindingError("CONTROLLED_FIXTURE cannot claim real_productivity_gain_claimed=True")
            if int(report.get("concurrency_ceiling", {}).get("recommended_wip_limit", 1)) > 1:
                raise EvidenceBindingError("CONTROLLED_FIXTURE cannot justify WIP > 1")

        seen_run_ids: set[str] = set()
        seen_receipt_hashes: set[str] = set()
        loaded_trials: list[dict[str, Any]] = []
        db_by_id = {t["trial_id"]: t for t in db_trials}
        trial_hashes = dict(report.get("trial_hashes") or {})
        if set(db_by_id) != set(trial_hashes):
            raise EvidenceBindingError("Journal trial IDs do not match overhead_report.json trial_hashes")

        for trial_id, expected_sha in sorted(trial_hashes.items()):
            db_t = db_by_id[trial_id]
            t_path = ev_root / "trials" / f"{db_t['task_id']}__{db_t['variant']}__rep{db_t['repetition']}.json"
            _reject_symlink(t_path, label=t_path.name)
            if not t_path.is_file():
                raise EvidenceBindingError(f"Missing trial artifact: {t_path}")
            t_bytes = t_path.read_bytes()
            actual_t_sha = hashlib.sha256(t_bytes).hexdigest()
            if actual_t_sha != expected_sha or actual_t_sha != db_t["trial_sha256"]:
                raise EvidenceBindingError(f"Tampered trial artifact hash for {trial_id}")
            t_doc = json.loads(t_bytes.decode("utf-8"))
            if t_doc.get("trial_id") != trial_id or t_doc.get("benchmark_id") != benchmark_id:
                raise EvidenceBindingError(f"Cross-benchmark replay or ID mismatch in {trial_id}")
            if t_doc.get("plan_sha256") != eval_row["plan_sha256"]:
                raise EvidenceBindingError(f"plan_sha256 mismatch in trial {trial_id}")
            if t_doc.get("receipts_sha256") != db_t["receipts_sha256"]:
                raise EvidenceBindingError(f"receipts_sha256 mismatch in trial {trial_id}")
            if t_doc.get("metrics") != db_t["metrics"]:
                raise EvidenceBindingError(f"Trial metrics mismatch against Journal in {trial_id}")
            rid = str(t_doc.get("run_id") or "")
            rsha = str(t_doc.get("receipts_sha256") or "")
            r_receipts = t_doc.get("round_receipts")
            if not isinstance(r_receipts, list) or not r_receipts:
                raise EvidenceBindingError(f"Missing round_receipts in {trial_id}")
            if any(rr.get("run_id") != rid for rr in r_receipts) or _canonical_sha256(r_receipts) != rsha:
                raise EvidenceBindingError(f"Recomputed round_receipts mismatch in {trial_id}")
            if not rid or rid != db_t.get("run_id") or rid in seen_run_ids:
                raise EvidenceBindingError(f"Duplicate or missing run_id replay in {trial_id}")
            if not rsha or rsha in seen_receipt_hashes:
                raise EvidenceBindingError(f"Replayed receipts_sha256 across trials in {trial_id}")
            seen_run_ids.add(rid)
            seen_receipt_hashes.add(rsha)

            # Cross-check against control_runs / control_rounds in Journal & verify actual round artifacts
            try:
                ctrl_run = journal.get_control_run(rid)
                ctrl_rounds = journal.list_control_rounds(rid)
            except StateConflict as exc:
                raise EvidenceBindingError(f"Missing Journal control run/rounds for {trial_id}: {exc}") from exc

            if (
                ctrl_run["state"] != t_doc.get("terminal_state")
                or ctrl_run["state"] != db_t.get("terminal_state")
                or ctrl_run["base_sha"] != t_doc.get("base_sha")
                or ctrl_run["source_sha"] != t_doc.get("source_sha")
                or ctrl_run["candidate_sha256"] != t_doc.get("candidate_sha256")
            ):
                raise EvidenceBindingError(f"Journal control_run mismatch for trial {trial_id}")
            expected_variant_policy = plan["variant_policies"][t_doc["variant"]]["policy_sha256"]
            if ctrl_run["policy_sha256"] != expected_variant_policy:
                raise EvidenceBindingError(f"Control run policy_sha256 mismatch for trial {trial_id}")
            if len(ctrl_rounds) != len(r_receipts) or int(t_doc["metrics"]["retries_rounds"]["rounds"]) != len(ctrl_rounds):
                raise EvidenceBindingError(f"Round count mismatch between trial and Journal for {trial_id}")
            if int(t_doc["metrics"]["retries_rounds"]["retries"]) != max(0, len(ctrl_rounds) - 1):
                raise EvidenceBindingError(f"Retry count mismatch for {trial_id}")

            run_ev_rel = str(t_doc.get("run_evidence_dir") or "")
            if not run_ev_rel:
                raise EvidenceBindingError(f"Missing run_evidence_dir for {trial_id}")
            run_ev_dir = (ev_root / run_ev_rel).resolve()
            if not run_ev_dir.is_relative_to(ev_root) or not run_ev_dir.is_dir():
                raise EvidenceBindingError(f"Invalid or missing run_evidence_dir for {trial_id}")
            _reject_symlink(run_ev_dir, label=f"run_evidence_dir:{trial_id}", stop_at=ev_root)

            for ctrl_r, rr in zip(ctrl_rounds, r_receipts):
                if (
                    int(ctrl_r["round_num"]) != int(rr["round_num"])
                    or ctrl_r["outcome"] != rr["outcome"]
                    or ctrl_r["verdict"] != rr["verdict"]
                    or ctrl_r.get("checks_summary_sha256", "") != rr.get("checks_summary_sha256", "")
                    or ctrl_r.get("auditor_report_sha256", "") != rr.get("auditor_report_sha256", "")
                    or ctrl_r.get("candidate_sha256", "") != rr.get("candidate_sha256", "")
                ):
                    raise EvidenceBindingError(f"Journal control_round mismatch in {trial_id} round {ctrl_r['round_num']}")
                if ctrl_r["outcome"] == "PASS":
                    try:
                        verify_round_evidence(
                            run=ctrl_run,
                            evidence_dir=run_ev_dir,
                            evidence_refs=ctrl_r.get("evidence_refs") or {},
                            candidate_sha256=ctrl_r["candidate_sha256"],
                            diff_sha256=ctrl_r["diff_sha256"],
                            policy_sha256=ctrl_r["policy_sha256"],
                            check_plan_sha256=ctrl_r["check_plan_sha256"],
                            selection_sha256=ctrl_r["selection_sha256"],
                            selected_ids=ctrl_r.get("selected_ids") or (),
                            checks_summary_sha256=ctrl_r["checks_summary_sha256"],
                            auditor_report_sha256=ctrl_r["auditor_report_sha256"],
                            manifest_sha256=ctrl_r.get("manifest_sha256", ""),
                            rubric=ctrl_r.get("rubric"),
                            findings=ctrl_r.get("findings"),
                            expected_round_num=int(ctrl_r["round_num"]),
                            require_post_audit=bool((ctrl_r.get("evidence_refs") or {}).get("post_audit_gates")),
                        )
                    except (ControlPlaneError, RoleAccessDenied, ValueError, OSError) as exc:
                        raise EvidenceBindingError(
                            f"Trusted round artifact verification failed for {trial_id} round {ctrl_r['round_num']}: {exc}"
                        ) from exc
                else:
                    _verify_non_pass_round_artifacts(run_ev_dir, ctrl_run, ctrl_r)

            if ctrl_run["state"] == "READY_FOR_HUMAN_REVIEW" and ctrl_rounds[-1]["outcome"] != "PASS":
                raise EvidenceBindingError(f"READY_FOR_HUMAN_REVIEW without terminal PASS round in {trial_id}")
            if ctrl_run["state"] != "READY_FOR_HUMAN_REVIEW" and int(t_doc["metrics"]["verified_slices"]) != 0:
                raise EvidenceBindingError(f"Non-terminal PASS trial claimed verified_slices > 0 in {trial_id}")

            loaded_trials.append(t_doc)

    # Recompute comparison and concurrency ceiling from verified trials and compare against saved report & Journal
    recomputed_comparison = aggregate_and_compare(plan=plan, trials=loaded_trials)
    if recomputed_comparison != report.get("comparison"):
        raise EvidenceBindingError("Saved overhead_report.json comparison does not match recomputed trial metrics")

    recomputed_ceiling = compute_concurrency_ceiling(
        plan=plan,
        comparison=recomputed_comparison,
        baseline_p0_open=True,
    )
    if recomputed_ceiling != report.get("concurrency_ceiling"):
        raise EvidenceBindingError("Saved overhead_report.json concurrency_ceiling does not match recomputed ceiling")

    expected_eval_summary = {
        "variants": recomputed_comparison["variants"],
        "overall_deltas": recomputed_comparison["overall_deltas"],
        "real_productivity_gain_claimed": report["real_productivity_gain_claimed"],
        "live_provider_evaluation": report["live_provider_evaluation"],
    }
    if eval_row.get("summary") != expected_eval_summary or eval_row.get("ceiling") != recomputed_ceiling:
        raise EvidenceBindingError("Journal overhead_evaluations summary/ceiling does not match recomputed report")

    for variant_summary in recomputed_comparison["variants"].values():
        if int(variant_summary.get("mandatory_safety_regressions", 0)) > 0:
            raise EvidenceBindingError("Mandatory safety regression recorded in benchmark report")

    return {
        "status": "VERIFIED",
        "benchmark_id": benchmark_id,
        "mode": report["mode"],
        "trial_count": len(loaded_trials),
        "plan_sha256": eval_row["plan_sha256"],
        "report_sha256": actual_report_sha,
        "recommended_wip_limit": eval_row["recommended_wip_limit"],
    }


def run_controlled_overhead_demo(
    *,
    repo: pathlib.Path,
    journal_path: pathlib.Path,
    evidence_dir: pathlib.Path,
    repetitions: int | None = None,
    benchmark_id: str = "P08E-COHORT-MATCHED-V1",
) -> dict[str, Any]:
    """Run reproducible P08-E matched controlled-fixture overhead benchmark and verify evidence."""
    _reject_symlink(repo, label="repo")
    repo_root = repo.resolve(strict=True)
    base_sha = _run_git(repo_root, "rev-parse", "HEAD")
    fixture = load_cohort_fixture(repo_root / DEFAULT_FIXTURE_REL)
    plan = build_overhead_benchmark_plan(
        benchmark_id=benchmark_id,
        baseline_revision=base_sha,
        cohort_spec=fixture,
        repetitions=repetitions,
        mode="CONTROLLED_FIXTURE",
        issue=445,
    )
    report = run_overhead_benchmark(
        journal_path=journal_path,
        evidence_dir=evidence_dir,
        plan=plan,
    )
    verification = verify_overhead_evidence(
        journal_path=journal_path,
        benchmark_id=benchmark_id,
        evidence_dir=evidence_dir,
    )
    return {"report": report, "verification": verification}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="P08-E Orchestration Overhead Evaluation CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_bench = sub.add_parser("benchmark", help="Run matched sequential vs orchestrated controlled benchmark")
    p_bench.add_argument("--repo", type=pathlib.Path, default=pathlib.Path.cwd())
    p_bench.add_argument("--journal", type=pathlib.Path, required=True)
    p_bench.add_argument("--evidence-dir", type=pathlib.Path, required=True)
    p_bench.add_argument("--repetitions", type=int, default=3)
    p_bench.add_argument("--benchmark-id", default="P08E-COHORT-MATCHED-V1")

    p_ver = sub.add_parser("verify", help="Verify SHA-bound overhead artifacts against Journal")
    p_ver.add_argument("--journal", type=pathlib.Path, required=True)
    p_ver.add_argument("--benchmark-id", required=True)
    p_ver.add_argument("--evidence-dir", type=pathlib.Path, default=None)

    p_st = sub.add_parser("status", help="Inspect persisted overhead evaluation and trials")
    p_st.add_argument("--journal", type=pathlib.Path, required=True)
    p_st.add_argument("--benchmark-id", required=True)

    p_ls = sub.add_parser("list", help="List persisted overhead evaluations")
    p_ls.add_argument("--journal", type=pathlib.Path, required=True)
    p_ls.add_argument("--limit", type=int, default=50)

    p_qd = sub.add_parser("queue-demo", help="Demonstrate bounded WIP=1 and queue cap enforcement")
    p_qd.add_argument("--journal", type=pathlib.Path, required=True)
    p_qd.add_argument("--evidence-dir", type=pathlib.Path, required=True)

    args = parser.parse_args(argv)
    os.umask(0o077)
    try:
        if args.command == "benchmark":
            res = run_controlled_overhead_demo(
                repo=args.repo,
                journal_path=args.journal,
                evidence_dir=args.evidence_dir,
                repetitions=args.repetitions,
                benchmark_id=args.benchmark_id,
            )
            print(json.dumps(redact_data(res), indent=2, sort_keys=True))
            return 0
        if args.command == "verify":
            res = verify_overhead_evidence(
                journal_path=args.journal,
                benchmark_id=args.benchmark_id,
                evidence_dir=args.evidence_dir,
            )
            print(json.dumps(res, indent=2, sort_keys=True))
            return 0
        if args.command == "status":
            _reject_symlink(args.journal, label="journal")
            with Journal(args.journal) as journal:
                ev = journal.get_overhead_evaluation(args.benchmark_id)
                trials = journal.list_overhead_trials(args.benchmark_id)
            print(json.dumps(redact_data({"evaluation": ev, "trials": trials}), indent=2, sort_keys=True))
            return 0
        if args.command == "list":
            _reject_symlink(args.journal, label="journal")
            with Journal(args.journal) as journal:
                rows = journal.list_overhead_evaluations(limit=args.limit)
            print(json.dumps(redact_data({"count": len(rows), "evaluations": rows}), indent=2, sort_keys=True))
            return 0
        if args.command == "queue-demo":
            res = demonstrate_bounded_queue(journal_path=args.journal, evidence_dir=args.evidence_dir)
            print(json.dumps(redact_data(res), indent=2, sort_keys=True))
            return 0
    except (OverheadError, ControlPlaneError, StateConflict, OSError, ValueError, subprocess.SubprocessError) as exc:
        safe_msg, _, _ = redact_text(str(exc), max_bytes=240)
        print(json.dumps({"status": "BLOCKED", "reason": safe_msg}))
        return 2
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
