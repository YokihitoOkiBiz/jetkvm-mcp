# Project technical context

See [AGENTS.md](../AGENTS.md) for shared safety rules, [CODEX.md](../CODEX.md) for Codex execution policy, and [README.md](../README.md) for user setup and Tool documentation.

## Architecture

```text
User
  ↓
Hermes Agent (PC2)
  ↓
MCP stdio
  ↓
jetkvm-mcp
  ↓
Persistent Playwright BrowserContext
  ↓
JetKVM official Web UI
  ↓
WebRTC video + HID RPC DataChannel
  ↓
JetKVM
  ↓
HDMI / USB HID
  ↓
PC1 macOS
```

## Why Playwright

The project uses the official JetKVM Web UI as its client instead of adding firmware or a private API to the device. This keeps Developer Mode and firmware modification unnecessary, reuses the official WebRTC/HID path, limits dependence on device internals, and keeps the delta from upstream small.

## Persistent session

While the MCP Server is running, it maintains one Chromium process, one BrowserContext, one JetKVM login, and one WebRTC session. Tool calls do not log in again.

This reduces reconnection cost and Tool latency and helps prevent competing WebRTC sessions. A normal browser displaying the same JetKVM KVM page can still compete with Playwright for the video stream and should be closed during MCP use.

## Current MCP Tools

Implemented and real-device verified:

- `take_screenshot`
- `analyze_screen`
- `plan_action`
- `execute_action`
- `move_mouse`
- `click`
- `double_click`
- `scroll`
- `press_key`
- `hotkey`
- `type_text`
- `unlock_pc`
- `ensure_unlocked`

Real-device execution follows the bounded dedicated-validation-PC rules in [AGENTS.md](../AGENTS.md).

## macOS unlock

`JETKVM_PC_PASSWORD` belongs only in the ignored `.env` file. `unlock_pc` and `ensure_unlocked` use local image/OCR evidence to classify the screen. They send credentials only after a high-confidence `locked` result, send nothing for `unknown`, never accept the password as a Tool argument, allow at most one authentication attempt per call, and do not retry automatically.

## Hermes integration

Integration uses Hermes Agent v0.20.4. The dedicated validation PC allowlist contains:

- `take_screenshot`
- `analyze_screen`
- `plan_action`
- `execute_action`
- `move_mouse`
- `click`
- `double_click`
- `scroll`
- `press_key`
- `hotkey`
- `type_text`
- `unlock_pc`
- `ensure_unlocked`

All entries have prior direct real-device validation. Hermes still serializes calls and gates write-capable Tools. The MCP configuration uses:

```yaml
trust: untrusted
supports_parallel_tool_calls: false
idle_timeout_seconds: 0
```

`take_screenshot` declares these MCP annotations:

- `readOnlyHint: true`
- `destructiveHint: false`
- `idempotentHint: true`
- `openWorldHint: false`

`analyze_screen` uses the same read-only annotations and performs local OCR on PC2. It returns the active application, visible text, coarse UI regions, click candidates, estimated PC1 pixel coordinates, and confidence without sending HID input.

`unlock_pc` and `ensure_unlocked` remain write-capable, fail closed for unknown state, and never retry authentication automatically.

## Known issue

If the official JetKVM Web UI is open in both a normal browser and Playwright, the WebRTC video can remain at `Loading video stream...`.

When this occurs:

1. Send no PC1 input.
2. Save the existing debug-page artifacts.
3. Close the normal browser's JetKVM session.
4. Use at most one explicitly authorized, safe reconnection attempt for diagnosis.

## Testing

The repository currently has nine TypeScript test files. The authoritative result is the latest execution of:

```sh
npm test
npm run build
```

Do not rely on a hard-coded test count; update this status if the test suite changes.

## Roadmap

The project is temporarily in autonomous remaining-tasks development mode.
PC1 is dedicated to validation; bounded JetKVM/Hermes Tool calls, allowlist
changes, and non-force commits/pushes may proceed without a separate
conversational confirmation. Secret handling, fail-closed authentication, and
all host sandbox/approval boundaries remain unchanged.

- [x] JetKVM hardware connection
- [x] Screenshot
- [x] Mouse
- [x] Click
- [x] Double click
- [x] Scroll
- [x] Keyboard
- [x] Hotkey
- [x] Text input
- [x] macOS unlock
- [x] MCP Server
- [x] GitHub repository
- [x] Hermes stdio connection
- [x] Invoke `take_screenshot` through Hermes and verify the resulting image
- [x] Local OCR Vision loop
- [x] Fail-closed safe action planning
- [x] Gradual write-Tool allowlist on the dedicated validation PC
- [x] Slack navigation and reversible draft-input validation
- [x] Jira read-only workflow
- [x] Google Sheets read-only workflow
- [x] Figma read-only workflow
- [x] VS Code workspace/Copilot delegation
- [ ] Prompt-injection defenses
- [ ] Multi-PC profiles
