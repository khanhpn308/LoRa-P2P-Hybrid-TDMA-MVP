# Harness Onboarding — WSL2/Linux Technical SOP (Native Fast Lane)

> **Status:** ACTIVE_ONBOARDING_TOOLING (không phải chứng nhận security/HIL/RF).
> **Scope:** Thành viên mới trên Linux/WSL2 (`x86_64`/`aarch64`): cài đặt tự động có manifest cho **Ubuntu 24.04 (`noble`)** và **Ubuntu 26.04 (`resolute`)**, cùng **Capability-based Compatibility** (`COMPATIBILITY_MODE`) cho bản phân phối Linux khác (`khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP`). Hướng dẫn thao tác từng bước cho người dùng: [`HARNESS_USER_GUIDE.md`](../HARNESS_USER_GUIDE.md).
> **Authority:** [`AGENTS.md`](../../../AGENTS.md), [`harness-fast-lane.md`](harness-fast-lane.md), và các Issue/ADR/contracts đã duyệt.

## TRIGGER
- Thiết lập máy mới, kiểm tra độ sẵn sàng môi trường theo profile (`core|firmware|backend|all`), hoặc chẩn đoán lỗi toolchain/CodeGraph/Docker/cache trước khi chạy `Chạy Issue #N`.

## INPUT
- Profile lựa chọn (`core`, `firmware`, `backend`, `all`, hoặc alias `web`/`infra` ánh xạ về `backend`).
- Tracked manifest/pin files (`scripts/harness_bootstrap_manifest.json`, `firmware/esp-idf-version.txt`, `.go-version`, `backend-go/go.mod`, `deploy/compose.yaml`) và cấu hình GitHub CLI của user.

## REQUIRED_CONTEXT
- **Tier 1 (Hot):** [`AGENTS.md`](../../../AGENTS.md).
- **Tier 2 (Task):** SOP này + [`harness-fast-lane.md`](harness-fast-lane.md) (khi chuẩn bị vận hành) hoặc [`harness-mcp-onboarding.md`](harness-mcp-onboarding.md) (khi cài optional MCP).
- **Tier 4 (Human-facing):** [`HARNESS_USER_GUIDE.md`](../HARNESS_USER_GUIDE.md) cho hướng dẫn người vận hành.

## PRECONDITIONS
1. Chạy trong terminal **Ubuntu WSL2** hoặc Linux (không dùng Windows PowerShell cho các lệnh Bash).
2. Mặc định `bash scripts/setup_harness.sh` là **diagnostics read-only**: không tự cài MCP, packages, sửa Git, gọi `sudo`, hay khởi động container.
3. Mọi bước cài đặt đều **explicit opt-in** và yêu cầu xác nhận rõ từ người dùng (`INSTALL`, `PULL`, `DAEMON`, `DOCKER_GROUP`, `INDEX`, `LOGIN`, `INSTALL MCP`).

## EXECUTE

### 1. Diagnostics & Onboarding Read-Only (mặc định)
```bash
cd ~/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP
bash scripts/setup_harness.sh                       # core read-only doctor
bash scripts/setup_harness.sh --profile all --json    # machine-readable status
bash scripts/setup_harness.sh --check-auth            # network check for gh session
bash scripts/setup_harness.sh --profile all --check-auth --onboarding
```
- `--smoke` giữ exit code nghiêm ngặt (`ENVIRONMENT_READY` + Task Quality). `--onboarding` phân tách `environment_ready` khỏi `task_quality_status` (`TASK_QUALITY_BLOCKED` trên current HEAD không làm fail environment check, nhưng `TASK_QUALITY_NOT_VERIFIED` hoặc lỗi runner vẫn block; `ONBOARDING_READY` không phải `AUTO_CHECK_PASS` hay quyền bypass Quality Gates).

### 2. Bootstrap Máy Mới (`--bootstrap`, Issue #472 / #482) & Cài Đặt Có Xác Nhận
```bash
bash scripts/setup_harness.sh --bootstrap      # wizard core-first: provider, profile, CodeGraph, optional MCP
bash scripts/setup_harness.sh --install-core   # chỉ cài apt packages thiếu: python3, git, gh (xác nhận INSTALL)
bash scripts/setup_harness.sh --install-mcp    # optional read-only MCP bridge (xem harness-mcp-onboarding.md)
```
- **Platform Support Classification (OS vs Capability):**
  - **Phát hiện động:** `(os_id, version_id, codename, machine_arch/deb_arch, wsl2)` đọc từ `/etc/os-release` (không chạy shell expansion), `/proc/version`/`WSL_*`, và `scripts/harness_bootstrap_manifest.json` (`supported_platforms` + `docker_apt`).
  - **`FULLY_SUPPORTED`:** Có installation manifest được phê duyệt **và** đã kiểm chứng cài đặt + vận hành thực tế (hiện tại: Ubuntu 24.04 `noble` `x86_64`).
  - **`NOT_VERIFIED`:** Có installation manifest được phê duyệt (ví dụ Ubuntu 26.04 `resolute` hoặc `aarch64`) nhưng chưa đủ bằng chứng thực thi live trên môi trường đích.
  - **`COMPATIBILITY_MODE`:** Bản Linux `x86_64`/`aarch64` chưa có OS installation manifest (ví dụ Debian 12, Ubuntu 22.04/25.04, Fedora): `--bootstrap` **không** tự động cài package OS/APT (`python3`, `git`, `gh`, `docker`), nhưng giữ nguyên và đánh giá dependency sẵn có; cho phép vận hành nếu vượt qua toàn bộ capability checks áp dụng theo profile.
  - **`UNSUPPORTED`:** Non-Linux/non-POSIX, thiếu `/etc/os-release`, lệch `VERSION_ID` vs `VERSION_CODENAME`, kiến trúc không hỗ trợ, thiếu capability bắt buộc, hoặc thất bại filesystem/security boundaries.
- **Providers & Node/Python:** Thiếu Codex (`0.172.0`) hoặc AGY (`1.5.21`) được tải từ URL chính thức trong manifest, kiểm tra SHA-256 (kèm SHA-512 với AGY) và cài user-local tại `~/.local/bin/{codex,agy}` (Linux `x86_64`/`aarch64`; không `curl | bash`, không tự nâng cấp bản sẵn có). Thiếu Node/npm ở profile `backend`/`all` cài user-local Node `v22.23.5` (npm `10.9.9`) xác minh SHA-256 vào `~/.local/share/lora-harness/` và link `~/.local/bin/{node,npm,npx}`. Thiếu `python3` chỉ hỏi `INSTALL` apt khi OS nằm trong manifest đã duyệt.
- **Version Pinning & Cache:** Đọc pin từ `firmware/esp-idf-version.txt` (`v6.1`), `.go-version` (`1.27.3`), `backend-go/go.mod`, `deploy/compose.yaml` (không dùng `latest`; tag không thay thế digest lock). Profile `firmware`/`all` hydrate cache `gateway_master` và `sensor_node` trong bản sao tạm ESP-IDF v6.1, kiểm tra hash & lockfile từng byte trước khi đưa vào checkout; `backend`/`all` dùng `npm ci` trong thư mục tạm với lifecycle scripts bị tắt (kiểm tra offline nếu cache đã có; dừng an toàn nếu lệch lockfile).
- **Docker Engine/Compose & Non-Mixed APT:** Giữ nguyên Docker Engine/Desktop và Node 22+ tương thích đang có. Khi thiếu Docker trên OS có manifest (`docker_apt.ubuntu.{noble,resolute}`, `amd64`/`arm64`), kiểm tra không xung đột (`docker.io`, `podman-docker`), cấu hình repo Docker chính thức qua GPG key pin SHA-256/SHA-512/fingerprint, tạo `/etc/apt/sources.list.d/docker.sources` khớp đúng một suite của host (chặn `BLOCKED`/fail nếu có `docker.list` legacy hoặc trộn/sai suite), cài các package pin riêng theo phiên bản Ubuntu, và kích hoạt `containerd.service`/`docker.service` qua `systemd` sau xác nhận `INSTALL` (hoặc hỏi `DAEMON` riêng nếu đã cài sẵn). Thêm user vào nhóm `docker` (`DOCKER_GROUP`) luôn hỏi xác nhận riêng.
- **Capability & Filesystem Probes (`harness_doctor.py`):** Kiểm chứng thực chất không chỉ kiểm tra tồn tại file: Python `>=3.10`, Git + clean filters, `gh --version` + auth config (`--check-auth` opt-in), CodeGraph (`>=1.6.2,<2.0.0`, schema, index/coverage/query + `INDEX_STALE` recovery hint `codegraph sync`), executable probe `codex --version`/`agy --version`, `docker info`/`docker compose version`, `node >=22` + `npm --version`, toolchain/cache theo profile, và `filesystem_boundaries` (non-symlinked repo / `AGENTS.md` / `.codegraph` / `~/.local` với quyền POSIX đọc/ghi/duyệt hợp lệ). Giữ nguyên Golden Journey không phụ thuộc file manifest trong repo tạm.
- **CodeGraph (`#476`, bắt buộc mọi profile):**
  - Pin `@colbymchenry/codegraph` `1.6.2` (`https://github.com/colbymchenry/codegraph/releases/tag/v1.6.2`, `SHA256SUMS`, MIT; tarball standalone Node 24 + `node:sqlite`, Linux `x86_64`/`aarch64` — `aarch64` chưa kiểm chứng phần cứng thực tế `NOT_VERIFIED`).
  - Bảo toàn bản tương thích (`>=1.6.2,<2.0.0`); bản cũ hơn, sai schema hoặc sai checksum => `BLOCKED_CODEGRAPH`.
  - Cài vào `~/.local/share/lora-harness/codegraph-v1.6.2-<target>` + symlink `~/.local/bin/codegraph` sau xác nhận `INSTALL`. Kiểm tra `codegraph status <repo> --json`; nếu thiếu/stale thì giải thích `.codegraph/` (~40–60 MB SQLite WAL, đã gitignore, không đụng working-tree) và yêu cầu xác nhận `INDEX` riêng (từ chối/lệch root => `BLOCKED_CODEGRAPH`, không có `SKIP`).
  - `harness_doctor.py` chạy offline 4 kiểm tra bắt buộc (`codegraph_cli`, `codegraph_index`, `codegraph_coverage`, `codegraph_query`). Ngôn ngữ có symbol/call graph: C/H (`.c`/`.h`), Go (`.go`), TS/TSX/JS (`.ts`/`.tsx`), Kotlin (`.kt`/`.kts`), Python (`.py`). Ngoài phạm vi graph: `*.sh`, `*.sql`, `*.md`, JSON/text/Kconfig/CMake (đọc có phạm vi trực tiếp).
- **Kích hoạt AI CLI & GitHub:**
  - `gh auth login` && `gh auth status` dưới user WSL bình thường.
  - **Codex:** Mở tại repo root, chọn Full Access qua UI `/permissions` (không tạo `harness-coordinator` giả trong Codex `/agents`).
  - **AGY:** Mở `agy` tại repo root, vào `/agents` chọn `harness-coordinator` (`.agents/agents/harness-coordinator.md`), chọn mức quyền CLI.

## MUST_NOT
- Never `chmod 666 /var/run/docker.sock`, `sudo pip`, `sudo docker` làm bằng chứng non-root, tự thêm user vào group `docker` không xác nhận, hoặc tự restart WSL.
- Never sửa local các file pin hoặc `scripts/harness_bootstrap_manifest.json`, reset/stash working tree có sẵn, hoặc chạy script chưa review từ PR lạ dưới quyền `root`.
- Never in/chụp/đính kèm token, key, `hosts.yml`, hoặc gán `READY` thành `BUILD_VERIFIED`/`HIL_VERIFIED`/`RF_VERIFIED`/`CI_PASS` (`OWNER_WAIVED` Actions != `CI_PASS`).

## STOP_CONDITIONS
- Exit `1`: bất kỳ `required` check nào fail trong strict mode (hoặc `environment_ready == false` trong `--onboarding`).
- Exit `2`: tham số CLI không hợp lệ.
- Thiếu CodeGraph, sai version, sai checksum, hoặc lệch `worktreeMismatch` => `BLOCKED_CODEGRAPH`.
- Cache lệch lockfile hoặc cấu hình MCP xung đột => dừng/giữ nguyên bản hiện có (MCP `SKIP` => `NOT_VERIFIED`).

## OUTPUT_CONTRACT
- `--json` trả `schema_version`, `profile`, `platform` (`os_id`, `version_id`, `codename`, `machine_arch`, `deb_arch`, `wsl2`, `manifest_approved`, `compatible`, `live_verified`, `support_status`), `platform_support_status` (`FULLY_SUPPORTED` | `COMPATIBILITY_MODE` | `NOT_VERIFIED` | `UNSUPPORTED`), `ready`, `failed_required_checks`, `checks`, `capabilities`, `limitations`, cùng `environment_ready`, `environment_failed_checks`, `task_quality_status`, `onboarding_ready` (`WARN` không block; `SKIP` là chưa chạy, không phải `PASS`).
- Báo cáo sự cố thường gặp và hướng dẫn xử lý chi tiết cho người dùng xem tại [`HARNESS_USER_GUIDE.md`](../HARNESS_USER_GUIDE.md).

## VERIFICATION
```bash
bash -n scripts/setup_harness.sh
python3 -m py_compile scripts/harness_doctor.py scripts/harness_bootstrap.py
python3 -m unittest tests/agent_harness/test_harness_doctor.py tests/agent_harness/test_harness_bootstrap.py -v
python3 scripts/harness_doctor.py --profile core --json
git diff --check
```
*(Local checks không thay thế security review cho script cài đặt.)*

## HANDOFF
- Khi môi trường `READY`, mở Codex/AGY tại repo root và giao `Tạo Issue, yêu cầu: ...`, `Chạy Issue #N`, hoặc `Nghiệm thu PR #N` theo [`HARNESS_USER_GUIDE.md`](../HARNESS_USER_GUIDE.md).
- Thành viên có thể mở **GitHub Issue → Harness onboarding checklist** để ghi nhận kết quả đã lọc sạch dữ liệu nhạy cảm.
