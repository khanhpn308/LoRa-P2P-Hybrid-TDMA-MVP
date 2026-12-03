# Hướng dẫn sử dụng Agent Harness (User Guide)

> **Phân tầng ngữ cảnh:** **Tier 4 — Cold Context (Human-Facing Documentation)**. Tài liệu này dành cho kỹ sư vận hành; **không** nạp mặc định vào prompt của Worker hoặc Fresh Auditor. Nguồn quy tắc chính thức của Agent nằm tại [`AGENTS.md`](../../AGENTS.md) và [`docs/agent_harness/README.md`](README.md).

## 1. Tổng quan & Mô hình 4 tầng ngữ cảnh

Agent Harness điều phối AI coding agent (Codex CLI & Antigravity `agy`) theo nguyên tắc **ít ngữ cảnh dư thừa nhất, kiểm chứng độc lập bằng Host Python**:

| Tầng (Tier) | Thành phần | Ai đọc & Khi nào |
|---|---|---|
| **Tier 1 — Hot Context** | [`AGENTS.md`](../../AGENTS.md) + Host G0 (`agent_context.py`) | Luôn nạp cho Coordinator, Worker và Auditor trước mọi thao tác. |
| **Tier 2 — Task Context** | Role `.agents/agents/*.md` + **chỉ** các SOP trong [`workflows/`](workflows/harness-fast-lane.md) thực sự cần cho route hiện tại | Nạp theo route lệnh (`Tạo Issue`, `Chạy Issue`, `Nghiệm thu PR`, `Refactor`). |
| **Tier 3 — Selective Knowledge** | Rule rows do Host chọn (`standards_policy.py`), playbooks, SX1276 4-file, `contracts/`, `docs/adr/`, governance/verification contracts (`ADR-0005`, `provider-decision.md`, `ADVANCED_PACK.md`, `QUALITY_SCORE.md`, `harness-pr-review-acceptance.md`, `schema.json`) | Chỉ nạp khi task chạm đúng domain/bề mặt liên quan; phân biệt rõ quy tắc chuẩn với báo cáo lịch sử. |
| **Tier 4 — Cold Context** | `HARNESS_USER_GUIDE.md` (tài liệu này), [`HARNESS_LEARNING_GUIDE.md`](HARNESS_LEARNING_GUIDE.md), báo cáo lịch sử (`FINAL_ACCEPTANCE_REPORT.md`, `OVERHEAD_EVALUATION.md`, `EXPERIMENT_LOG.md`, `CONTEXT_OPTIMIZATION_REPORT.md`), [`archive/`](archive/AI_TASK_START_PROTOCOL.md), [`references/`](references/harness-engineering/README.md) | Con người hoặc tác vụ nghiên cứu chuyên biệt; **không** nạp vào Worker/Auditor mặc định. |

---

## 2. Cài đặt & Bootstrap máy mới (Ubuntu 24.04 / 26.04 WSL2 & Linux Compatibility Mode)

Mở terminal **Ubuntu/Linux trong WSL2** hoặc Linux native (không dùng Windows PowerShell cho lệnh Bash):

```bash
cd ~/projects/iot
git clone https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP.git
cd LoRa-P2P-Hybrid-TDMA-MVP
```

### 2.1 Chẩn đoán read-only mặc định (không tự sửa máy)
```bash
bash scripts/setup_harness.sh                             # Kiểm tra nhanh profile core
python3 scripts/harness_doctor.py --profile all --repo . --json
bash scripts/setup_harness.sh --profile all --repo . --smoke
bash scripts/setup_harness.sh --profile all --check-auth --onboarding
```
`harness_doctor.py` phân loại nền tảng theo 4 mức: `FULLY_SUPPORTED` (Ubuntu 24.04 `x86_64` đã kiểm chứng live), `NOT_VERIFIED` (có manifest nhưng chưa kiểm chứng live như Ubuntu 26.04 hoặc `aarch64`), `COMPATIBILITY_MODE` (Linux khác có sẵn đầy đủ dependency vượt qua capability checks), và `UNSUPPORTED` (non-Linux, lệch `os-release`, thiếu capability hoặc lỗi filesystem/security gate).

### 2.2 Bootstrap có xác nhận (`--bootstrap`)
```bash
bash scripts/setup_harness.sh --bootstrap
```
Wizard cho phép chọn:
- **Nền tảng:** Tự cài đặt theo manifest trên **Ubuntu 24.04 (`noble`)** và **Ubuntu 26.04 (`resolute`)** (`x86_64`/`aarch64`, bảo vệ chống trộn APT `docker.sources` / `docker.list`); trên Linux khác chưa có manifest, wizard chạy ở **`COMPATIBILITY_MODE`** (không tự cài package OS/APT, chỉ đánh giá và dùng lại dependency sẵn có nếu đạt chuẩn).
- **Profiles:** `core` (Git, Python, `gh`, AI CLI, CodeGraph), `firmware` (`core` + Docker + `espressif/idf:v6.1` + cache), `backend` (`core` + Go `1.27.3` + Node `v22.23.5` + Web `node_modules` + Docker/Compose/images), hoặc `all`. (`web` và `infra` là alias tương thích của `backend`).
- **Xác nhận tường minh:** Wizard hiển thị kế hoạch theo [`scripts/harness_bootstrap_manifest.json`](../../scripts/harness_bootstrap_manifest.json) và chỉ cài khi bạn nhập từ khóa xác nhận (`INSTALL`, `PULL`, `DAEMON`, `DOCKER_GROUP`, `INDEX`, `LOGIN`, `INSTALL MCP`).
- **Cài lẻ từng phần (khi cần):**
  - Core apt packages (`python3`, `git`, `gh`): `bash scripts/setup_harness.sh --install-core`
  - Optional read-only MCP bridge (`mcp==2.3.0`, 3 tools `harness_preflight`, `harness_status`, `harness_verify_candidate`): `bash scripts/setup_harness.sh --install-mcp` (chi tiết tại [`harness-mcp-onboarding.md`](workflows/harness-mcp-onboarding.md)).
  - Chi tiết kỹ thuật về pin phiên bản, checksum & cache hydration: [`harness-onboarding.md`](workflows/harness-onboarding.md).

### 2.3 Đăng nhập GitHub
```bash
gh auth login
gh auth status
```
Luôn đăng nhập bằng user WSL/Linux bình thường; **không** chia sẻ token hoặc nội dung `~/.config/gh/hosts.yml`.

---

## 3. CodeGraph (`@colbymchenry/codegraph` v1.6.2): Cài đặt, Sync & Tự phục hồi `INDEX_STALE`

CodeGraph là bắt buộc ở mọi profile (`core`, `firmware`, `backend`, `all`) và là cổng bắt buộc trước khi đọc mã nguồn trong `Tạo Issue, yêu cầu: ...` và `Structural Refactor`.

### 3.1 Kiểm tra & khởi tạo ban đầu
```bash
codegraph --version
codegraph status . --json
codegraph init -y .          # Chỉ chạy khi chưa có .codegraph/ và bạn đồng ý tạo chỉ mục cục bộ
```
- **Ngôn ngữ được graph phủ:** `c`, `cpp`, `go`, `typescript`, `tsx`, `javascript`, `kotlin`, `python`.
- **Ngoài phạm vi graph:** `*.sh`, `*.sql`, `*.md`, YAML/JSON/Kconfig/CMake (đọc có phạm vi trực tiếp).

### 3.2 Chính sách tự phục hồi `INDEX_STALE`
Khi `codegraph status . --json` trả trạng thái `INDEX_STALE` (tức `.codegraph/` đã khởi tạo, đúng root `worktreeMismatch == null`, `index.state == "complete"`, nhưng có `pendingChanges` added/modified/removed > 0):
1. Agent được phép chạy `codegraph sync .` (chỉ cập nhật cache cục bộ `.codegraph/`).
2. Agent chạy lại `codegraph status . --json` để kiểm tra.
3. Chỉ tiếp tục khi trạng thái mới là **`READY`** (`worktreeMismatch == null`, `index.state == "complete"`, `pendingChanges == 0`).
4. **Giới hạn bất biến:** Tuyệt đối không sửa file đang track trong repo, không bỏ qua bất kỳ gate nào, và không tự cài đặt gói phụ thuộc trong quá trình sync. Các lỗi `INDEX_MISSING`, `INVALID_TOOL`, `INCOMPATIBLE_VERSION`, `WRONG_ROOT`, `INDEX_INCOMPLETE`, `COVERAGE_EMPTY`, `UNSUPPORTED_COVERAGE` hoặc vẫn không `READY` sau sync đều dừng fail-closed ở **`BLOCKED_CODEGRAPH`** (không fallback sang quét `grep`/`find`/`cat` toàn repo).

---

## 4. Kích hoạt Codex CLI & Antigravity (AGY)

1. Mở CLI tại **thư mục gốc repository**:
   - **Codex CLI:** Chạy `codex` tại root repo, vào `/permissions` và chọn mức quyền phù hợp (ví dụ Full Access). Không cần tạo profile ảo trong `/agents` của Codex.
   - **Antigravity (`agy`):** Mở `agy` tại root repo, vào `/agents` chọn `harness-coordinator` (cho `Chạy Issue #N` / `Nghiệm thu PR #N` / `Refactor`) hoặc `harness-issue-creator` (cho `Tạo Issue, yêu cầu: ...`), rồi chọn preset quyền CLI (ví dụ Turbo).
2. **Sau khi cập nhật file agent (`.agents/agents/*.md`) hoặc MCP:** Thoát và khởi động lại AGY/Codex, sau đó chạy một prompt kiểm tra read-only vô hại (hoặc `/mcp`) trước khi giao task thật.
3. **Lưu ý bảo mật (`SUPERVISED_ONLY`):** Full Access / Turbo chỉ cấp quyền thao tác CLI trong phiên làm việc của bạn, **không** phải OS/network sandbox ([`provider-decision.md`](governance/provider-decision.md)).

---

## 5. Ba luồng lệnh vận hành chính (+ Structural Refactor)

| Lệnh nhập vào AI CLI | Mục đích | Kết quả & Giới hạn |
|---|---|---|
| **`Tạo Issue, yêu cầu: <mô tả>`** | Phân tích yêu cầu theo CodeGraph, tìm trùng lặp, tách scope 3 phần và đề xuất GitHub Issue từ `.github/ISSUE_TEMPLATE/`. | **Không** sửa file, **không** tạo branch/worktree/PR. Chỉ chạy 1 lần `gh issue create` sau khi bạn duyệt cả scope lẫn việc tạo Issue, rồi dừng. |
| **`Chạy Issue #N`** | Triển khai 1 Issue đang `OPEN` theo Native Fast Lane (`G0–G6`): worktree riêng, Host G0 + rule selection, Worker sửa đúng `Target Directories`, `check.py` + `quality_gates.py`, Fresh Auditor độc lập, mở **Draft PR**. | Không tự merge, không sửa `main`, không tự flash ESP32 hay phát RF. |
| **`Nghiệm thu PR #N`** | Đánh giá PR **strictly read-only** qua `pr_review.py` + Fresh Independent Auditor (`PR-01..PR-08`). | Xuất verdict (`READY_FOR_HUMAN_REVIEW`, `CHANGES_REQUESTED`, `BLOCKED`, `NOT_VERIFIED`). `ready_to_merge` luôn là `false`. Chỉ đăng comment lên PR khi có `--publish-comment`. |
| **`Refactor lại codebase này.` / `Chạy CCARS Refactor Issue #N` / `Refactor backend #N`** | Tổ chức lại cấu trúc C (`CPL-001..008`) hoặc Go (`GPL-001..008`) bảo toàn hành vi. | Nếu chưa có Issue `OPEN` + allowed paths + R2/R3 approval: mặc định chạy `AUDIT_ONLY` → `PLAN_ONLY` (không ghi file). Bắt buộc CodeGraph preflight & refresh sau patch. |

---

## 6. Khôi phục phiên làm việc & Chẩn đoán sự cố (`feature_state.py`, `observability.py`)

Khi phiên AI bị gián đoạn giữa chừng hoặc cần kiểm tra trạng thái thực thi lưu tại Host SQLite ngoài repo:

```bash
# Khôi phục trạng thái, unit đang ACTIVE, drift và next_action an toàn
python3 scripts/agent_harness/feature_state.py session-start --issue <N> --repo <candidate> --state <host-state.sqlite>

# Lưu checkpoint thủ công hoặc đóng phiên (tự dọn scratch có .harness-owner.json, giữ nguyên worktree & bằng chứng)
python3 scripts/agent_harness/feature_state.py checkpoint --issue <N> --repo <candidate> --state <host-state.sqlite> --next-action "..."
python3 scripts/agent_harness/feature_state.py session-close --issue <N> --repo <candidate> --state <host-state.sqlite> --evidence-dir <host-evidence-dir> --next-action "..."

# Chẩn đoán lỗi từ tín hiệu đã ghi (đã lọc credentials) & bản đồ lớp runtime
python3 scripts/agent_harness/observability.py query --state <host-state.sqlite> --diagnose
python3 scripts/agent_harness/observability.py runtime-map --state <host-state.sqlite>
```

---

## 7. Xử lý sự cố thường gặp (Troubleshooting)

| Triệu chứng | Nguyên nhân thường gặp | Cách xử lý an toàn |
|---|---|---|
| `BLOCKED_CODEGRAPH` (`INDEX_STALE`) | Có thay đổi pending trong `.codegraph/` | Chạy `codegraph sync .` rồi kiểm tra `codegraph status . --json` phải đạt `READY`. |
| `BLOCKED_CODEGRAPH` (`WRONG_ROOT` / `INDEX_MISSING`) | Đang chạy trên worktree chưa init hoặc lệch `projectPath` | Chạy `codegraph init -y <repo-root>` tại đúng worktree sau khi xác nhận đường dẫn. |
| `working_tree: WARN` ở repo chính | Có thay đổi local chưa commit | Giữ nguyên, **không** `git reset`/`stash`. Tạo isolated worktree mới từ `HEAD` sạch cho `Chạy Issue #N`. |
| `SECRET-SCAN` fail | Có pattern khóa/mật khẩu trong file tracked hoặc index | Gỡ khỏi worktree **và** index; xoay khóa qua Owner nếu lộ thật. Không in nội dung secret ra log. |
| `ai_provider: FAIL` | `codex` hoặc `agy` chưa có trong `PATH` | Cài qua `--bootstrap` hoặc thêm `~/.local/bin` vào `PATH`, mở shell mới. |
| `docker_daemon: FAIL` / `esp_idf_image: FAIL` | Docker daemon chưa chạy hoặc thiếu `espressif/idf:v6.1` | Kiểm tra `docker context ls` / `systemd`; kéo `docker pull espressif/idf:v6.1` khi được phép. Không `chmod 666 /var/run/docker.sock`. |
| `go` version mismatch | Host `go` lệch pin `.go-version` (`1.27.3`) | Cài đúng Go `1.27.3` hoặc dùng container `golang:1.27.3-alpine` qua `check.py`. |
| GitHub Actions không chạy (`OWNER_WAIVED`) | Chính sách repo hiện tại | Không tính là `CI_PASS` và **không** miễn trừ kiểm tra local (`check.py` / `quality_gates.py`). |

---

## 8. Tài liệu tham khảo liên quan
- Bản đồ toàn bộ tài liệu Harness: [`docs/agent_harness/README.md`](README.md)
- Chi tiết cài đặt & bootstrap kỹ thuật: [`workflows/harness-onboarding.md`](workflows/harness-onboarding.md) · [`workflows/harness-mcp-onboarding.md`](workflows/harness-mcp-onboarding.md)
- Tài liệu học tập kiến trúc Harness: [`HARNESS_LEARNING_GUIDE.md`](HARNESS_LEARNING_GUIDE.md)
- Tài liệu sản phẩm & kiến trúc LoRa: [`docs/README.md`](../README.md)
