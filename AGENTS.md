# Project overview

This repository is an open-source project for operating a business computer that is not directly accessible through an API or MCP. The control path is:

```text
Hermes Agent on PC2
  → MCP
jetkvm-mcp
  → WebRTC video / HID
JetKVM
  → HDMI / USB
PC1 macOS
```

PC1 is expected to run applications such as Chrome, Jira, Google Sheets, Figma, VS Code, GitHub Copilot, and GitHub CLI.

The design model is:

- The agent on PC2 coordinates work.
- GitHub Copilot on PC1 may perform implementation work when explicitly directed.
- jetkvm-mcp abstracts PC1's screen, keyboard, and mouse.
- Keep JetKVM hardware and firmware as close to the official implementation as possible.
- Do not depend on Developer Mode or Cloud/Remote Access.

## Priority

When requirements conflict, use this order:

1. Security
2. Prevent unintended PC1 input
3. Keep tests green
4. Keep the build green
5. Preserve official JetKVM behavior
6. Maintainability
7. Development speed

## Secret handling

These rules are absolute:

- Never commit `.env`.
- Never log passwords, tokens, or API keys.
- Never output `JETKVM_PASSWORD` or `JETKVM_PC_PASSWORD`.
- Never include secrets in MCP responses or exceptions.
- Never put real secrets in README files, examples, tests, fixtures, screenshots, or filenames.

## PC1 safety

PC1 is a dedicated validation machine for this project. During the active
remaining-tasks development mode, agents may run these tools without a
separate conversational confirmation:

- `take_screenshot`
- `analyze_screen`
- `move_mouse`
- `click`
- `double_click`
- `scroll`
- `press_key`
- `hotkey`
- `type_text`
- `unlock_pc`
- `ensure_unlocked`

For ordinary UI actions, inspect the observed state before deciding whether a
bounded corrective attempt is safe. Unlock and login remain limited to one
authentication attempt per call and must never enter an automatic retry loop.
When authentication state is uncertain, fail closed and send no credential or
Enter input. Codex CLI sandbox and approval prompts remain authoritative and
must not be bypassed.

The following prohibitions remain absolute: secret disclosure, force push,
destructive business-data changes, JetKVM Cloud/Remote Access, Developer Mode,
public SSH exposure, and dangerous persistent macOS security changes.

## Development rules

After code changes, normally run:

```sh
npm test
npm run build
```

Do not break existing tests. Reuse the official JetKVM Web UI, WebRTC, and HID RPC behavior wherever possible. Do not modify JetKVM firmware or hardware without separate, explicit approval.

Project-scoped dependency changes, Hermes configuration/allowlist updates, and
non-force `git add`, `git commit`, `git push`, and branch creation are permitted
without a separate conversational confirmation while completing the roadmap.

## Documentation

Use comments where the design intent is not obvious. Prefer these labels:

- `WHY:` why the design was chosen
- `SECURITY:` what threat or unintended action is prevented
- `FLOW:` the relevant execution sequence
- `UPSTREAM:` the relationship to the official JetKVM implementation

## Reference documents

- [CODEX.md](CODEX.md) defines the concrete Codex CLI operating policy.
- [.codex/PROJECT.md](.codex/PROJECT.md) records architecture and current implementation status.
