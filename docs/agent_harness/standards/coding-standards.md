# Engineering and review standards

- One GitHub Issue per coherent change, linked PR, acceptance criteria and evidence.
- Use branch naming `feature/<issue>-...`, `fix/<issue>-...`; review before merge.
- C on ESP-IDF: bounded static/pool memory, explicit lifetime and ownership, bounded queues, no blocking in ISR, serialize SX1276 radio operations, WDT/recovery.
- Go: explicit context cancellation/timeouts, idempotent MQTT ingestion, database migrations, parameterized SQL, restricted concurrent goroutines.
- API: OpenAPI versioning, WSS/REST secure auth, server-side RBAC.
- CI builds are not HIL, time measurement, RF certification or deployment approval.
- AI-generated code must include relevant tests and be human-reviewed; no fabricated logs/benchmarks/citations.
- Never commit SDK `sdkconfig` with secrets, private certificates, access keys, raw production dumps or build artifacts.

## Mandatory path-scoped Issues

- Every Issue (including manually created and AI-generated tasks) MUST specify `Target Directories (allowed paths)` using repo-root-relative paths.
- Engineers and AI may modify only the paths listed. Update Issue scope and obtain owner/cross-team review **before** adding any other path, including tests, docs, migrations and contracts.
- PR authors must repeat allowed paths; reviewers compare the PR `Files changed` to the Issue, not just the label.
- Current checks validate templates and structure; `scripts/agent_harness/core/scope.py` enforces `Target Directories (allowed paths)` in Harness-controlled flows. See [`task-breakdown-readiness.md`](../../development/task-breakdown-readiness.md).

## Mandatory standards & tooling baseline (Owner #137 / ADR-0003 / ADR-0004)

- **Firmware (C / ESP-IDF v6.1):** Pin `v6.1` per [`firmware/esp-idf-version.txt`](../../../firmware/esp-idf-version.txt) and [ADR-0003](../../adr/0003-esp-idf-v6-1.md). Sole canonical standard: [C Coding Standard v2](firmware/C_CODING_STANDARD_V2.md) (unifies technical rules, pre-edit placement `CPL-001..008`, and structural refactoring obligations `§0.1`; `MUST`/`MUST_NOT` bind via Owner #137, Host-selected per task). Radio MAC follows [ADR-0004 CAD/CSMA-CA](../../adr/0004-pure-cad-csma-ca-mac.md) (superseding Hybrid TDMA).
- **Backend (Go 1.27.3):** Match root [`.go-version`](../../../.go-version) and [`backend-go/go.mod`](../../../backend-go/go.mod) (`GOTOOLCHAIN=local`, no `@latest` auto-upgrades). Sole canonical standard: [Go Backend Engineering Standard v2](backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md) (unifies technical rules, pre-edit placement `GPL-001..008`, and structural refactoring obligations `§0.1`; superseding historical [`GO_BACKEND_ENGINEERING_STANDARD_V1.0.md`](../archive/standards/GO_BACKEND_ENGINEERING_STANDARD_V1.0.md) DRAFT). See [standards-migration.md](standards-migration.md) for the consolidated Rule ID crosswalk and [harness-fast-lane.md](../workflows/harness-fast-lane.md) for refactoring execution.
- **Backend stack:** HTTP routing `net/http` stdlib; PostgreSQL `pgx/v5`; MQTT 5.0 `eclipse/paho.golang` (`autopaho`/`paho`). No ORM or unapproved extra broker/cache services.
