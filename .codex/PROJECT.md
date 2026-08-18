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
- `move_mouse`
- `click`
- `double_click`
- `scroll`
- `press_key`
- `hotkey`
- `type_text`
- `unlock_pc`
- `ensure_unlocked`

Real-device execution remains subject to the approval rules in [AGENTS.md](../AGENTS.md).

## macOS unlock

`JETKVM_PC_PASSWORD` belongs only in the ignored `.env` file. `unlock_pc` and `ensure_unlocked` use local image/OCR evidence to classify the screen. They send credentials only after a high-confidence `locked` result, send nothing for `unknown`, never accept the password as a Tool argument, allow at most one authentication attempt per call, and do not retry automatically.

## Hermes integration

Integration is in progress against Hermes Agent v0.20.4. The Hermes allowlist contains only:

- `take_screenshot`
- `analyze_screen`
- `plan_action`
- `ensure_unlocked`

Other write-capable Tools are not exposed to Hermes. The MCP configuration uses:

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

`ensure_unlocked` remains write-capable and requires explicit user approval before real-device execution.

## Known issue

If the official JetKVM Web UI is open in both a normal browser and Playwright, the WebRTC video can remain at `Loading video stream...`.

When this occurs:

1. Send no PC1 input.
2. Save the existing debug-page artifacts.
3. Close the normal browser's JetKVM session.
4. Use at most one explicitly authorized, safe reconnection attempt for diagnosis.

## Testing

The repository currently has seven TypeScript test files. The authoritative result is the latest execution of:

```sh
npm test
npm run build
```

Do not rely on a hard-coded test count; update this status if the test suite changes.

## Roadmap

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
- [ ] Invoke `take_screenshot` through Hermes and verify the resulting image
- [x] Local OCR Vision loop
- [x] Fail-closed safe action planning
- [ ] Gradual write-Tool allowlist
- [ ] Jira workflow
- [ ] Google Sheets workflow
- [ ] Figma workflow
- [ ] VS Code/Copilot delegation
- [ ] Prompt-injection defenses
- [ ] Multi-PC profiles
