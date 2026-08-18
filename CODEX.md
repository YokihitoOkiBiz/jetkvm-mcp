# Codex operating policy

This file defines project-level guidance for Codex CLI. It does not disable or bypass Codex sandboxing, approvals, or host security controls. See [AGENTS.md](AGENTS.md) for shared agent rules and [.codex/PROJECT.md](.codex/PROJECT.md) for technical context.

## Safe operations

Codex may normally proceed without a separate project-level confirmation for the following operations. If Codex CLI itself requests approval, respect that request.

### Read and investigation

- `pwd`, `ls`, `find`, `rg`, `grep`, `cat`, `head`, `tail`, read-only `sed`, `file`, and `stat`
- `git status`, `git diff`, `git log`, and `git show`
- `gh repo view`
- Command `--help` output

### Development

Within this project directory:

- Edit TypeScript, JavaScript, tests, README files, documentation, and examples.
- Create diagnostic files that contain no secrets.
- Run `npm test`, `npm run build`, and `npm run lint` when that script exists.
- Run project-scoped `npx` or `tsx` test commands.

### Existing dependencies

- Run `npm install` or `npm ci` for dependencies already declared in `package.json`.
- Explain the reason and obtain user approval before adding a new dependency.

### Hermes read-only diagnostics

- `hermes --version`, `hermes --help`, and `hermes mcp --help`
- `hermes mcp list` and `hermes mcp test`
- Read Hermes source code and configuration specifications.
- Perform MCP Tool discovery without invoking a Tool.

### JetKVM read-only operations

- Invoke `take_screenshot`.
- Analyze previously saved screenshots, `debug-page.html`, and `debug-page.png`.

## Require explicit user approval

Stop and ask immediately before any operation in this section.

### PC1 input

- `move_mouse`, `click`, `double_click`, `scroll`
- `press_key`, `hotkey`, `type_text`
- `unlock_pc`, `ensure_unlocked`

### Git and GitHub mutations

- `git commit`, `git push`, `git reset`, `git rebase`, or `git clean`
- Any `checkout` or `restore` operation that discards changes
- Repository setting changes, Releases, Issues, or Pull Request mutations

### OS and global environment

- `sudo`, deletion with `rm` or `rmdir`, and `brew install` or `brew uninstall`
- `launchctl`, `defaults write`, system, network, or firewall changes
- Changes to `~/.zshrc`, `~/.hermes/config.yaml`, or similar user-level configuration
- `chmod` or `chown`, except ordinary project-file permission maintenance

### JetKVM changes

- Firmware or JetKVM setting changes
- Enabling Cloud/Remote Access, Developer Mode, or SSH
- Reboot or reset

### Secrets

- Changing `.env`
- Displaying a secret
- Generating, changing, or outputting passwords, tokens, or API keys

## Failure policy

Codex may autonomously repeat this safe development loop:

```text
investigate
  → edit project files
  → npm test
  → npm run build
```

Stop when the next required action needs explicit approval. Do not turn a failed PC1 operation into an automatic retry.

## Approval note

This document describes when Codex may judge project work safe to continue without an additional conversational confirmation. It does not grant “auto approve” and cannot override Codex CLI approval controls.

If the UI offers “Yes, and don't ask again...” for a safe read-only command prefix, that choice belongs to the user. Codex must not circumvent or simulate approval.
