# ETROBO MCP Server (MVP)

ETROBO向けMCP Serverです。  
AI(Codex/ChatGPT)に対して、ログ・設定・診断と、制御系Toolを公開します。

## Safety Policy

既定では read-only 系中心で、write/実行系は環境変数で明示有効化します。

許可:
- 走行ログ取得
- テレメトリ解析
- モータ/エンコーダ診断
- 実行評価調整ループの補助

write系有効化:
- `ETROBO_MCP_ALLOW_WRITE=1`

`.env`:

- リポジトリルートの `.env` を起動時に自動ロードします
- 例: `ETROBO_MCP_ALLOW_WRITE=1`

## Tools

- `get_latest_run`: 最新走行ログのサマリ取得
- `list_mission_profiles`: `spike/config/missions_*.yaml` の一覧と `profile_id` を取得
- `analyze_line_trace`: ライン追従ログ解析
- `check_motor_health`: モータ/エンコーダ診断
- `get_robot_config`: 現在設定取得
- `set_mission_profile_config`: `config/robot_config.yaml` の mission profile 選択設定を更新
- `start_run`: 指定ミッション範囲で走行開始コマンド送信
- `stop_run`: 緊急停止コマンド送信
- `motor_test`: 左右PWM指定のモータテスト
- `validate_workspace`: `make verify` などの検証実行
- `update_robot_config`: 設定ファイル内容の更新（バックアップ作成可）
- `judge_trace_run`: `state_id=5` などの条件で最新runを採点
- `tune_actions_trace_left`: `actions_trace_left.yaml` のPID/timeout調整と `gen-mission`
- `tune_trace_profile`: `profile_id` 指定で該当traceミッション設定を調整
- `wait_for_state`: `telemetry/latest` を監視して `state_id` 到達待ち
- `calibration_control`: `apply_values / confirm / skip` をAPI経由で実行
- `run_one_cycle`: build/transfer/start/calibration/run/wait/analyze/tune/shutdown を1サイクル実行

## Recommended Flow

1. `list_mission_profiles` で利用可能な `profile_id` を確認
2. `set_mission_profile_config` で実行対象profileを設定
3. `run_one_cycle` を実行（必要なら `tune.profile_id` を指定）
4. `compare_runs` で前回との差分を評価

## Run

```bash
cd etrobo-mcp-server
npm install
npm run dev
```

### HTTP mode (for ChatGPT Web custom MCP)

```bash
cd etrobo-mcp-server
npm run dev:http
```

Environment variables:

- `ETROBO_MCP_TRANSPORT=http`
- `ETROBO_MCP_HTTP_HOST` (default: `0.0.0.0`)
- `ETROBO_MCP_HTTP_PORT` (default: `8081`)
- `ETROBO_MCP_HTTP_PATH` (default: `/mcp`)

Endpoint example:

- `http://<host>:8081/mcp`

Notes:

- ChatGPT Web does not connect to local MCP directly. Expose this endpoint via HTTPS reverse proxy (nginx/caddy/cloudflared etc.) and register that remote URL in ChatGPT developer mode.
- Keep authentication / network restrictions in front of this endpoint before publishing.

### ngrok quick start

From repository root:

```bash
make mcp-ngrok
```

This command:

- starts MCP HTTP server in background (`/tmp/etrobo-mcp-http.log`)
- opens an HTTPS tunnel with ngrok
- keeps running until `Ctrl+C` (then MCP HTTP server is also stopped)

Optional variables:

- `MCP_HTTP_PORT` (default: `8081`)
- `MCP_HTTP_HOST` (default: `0.0.0.0`)
- `MCP_HTTP_PATH` (default: `/mcp`)
- `MCP_NGROK_BIN` (default: `ngrok`)
- `MCP_NGROK_DOMAIN` (optional reserved domain)

Register this URL in ChatGPT:

- `https://<your-ngrok-domain>/mcp`

### cloudflared quick start

From repository root:

```bash
make mcp-cloudflared
```

This command:

- reuses existing MCP HTTP server if already running; otherwise starts it in background (`/tmp/etrobo-mcp-http.log`)
- opens an HTTPS tunnel with Cloudflare Tunnel (`cloudflared tunnel --url ...`)
- keeps running until `Ctrl+C` (then MCP HTTP server is also stopped)

Optional variables:

- `MCP_HTTP_PORT` (default: `8081`)
- `MCP_HTTP_HOST` (default: `0.0.0.0`)
- `MCP_HTTP_PATH` (default: `/mcp`)
- `MCP_CLOUDFLARED_BIN` (default: `cloudflared`)

Register this URL in ChatGPT:

- `https://<generated-domain>/mcp`

### cloudflared named tunnel (fixed domain)

Prerequisites (one-time):

```bash
cloudflared tunnel login
cloudflared tunnel create etrobo-mcp
cloudflared tunnel route dns etrobo-mcp mcp.example.com
```

Run (from repository root):

```bash
make mcp-cloudflared-named MCP_CF_TUNNEL_NAME=etrobo-mcp MCP_CF_HOSTNAME=mcp.example.com
```

Notes:

- This target reuses existing MCP HTTP server if already running, otherwise starts it.
- `MCP_CF_HOSTNAME` is optional at runtime. If omitted, DNS route update is skipped.
- Register this fixed endpoint in ChatGPT:
  `https://mcp.example.com/mcp`

## Codex MCP 設定例

```toml
[mcp_servers.etrobo]
command = "npm"
args = ["run", "dev"]
cwd = "/home/lpond/etrobo/raspike-v006/sdk/workspace/etrobo2026/etrobo-mcp-server"
```

CLI例:

```bash
codex mcp add etrobo --cwd /home/lpond/etrobo/raspike-v006/sdk/workspace/etrobo2026/etrobo-mcp-server -- npm run dev
codex mcp list
```

## Future Write Tools Policy

write系Toolを追加する際は、以下を必須にします。

- 許可範囲チェック
- 変更前後diff表示
- 人間承認
- rollback可能なバックアップ
- 実機操作タイムアウト
- emergency stop
