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

### Dependencies

- Run `npm install` or `npm ci` for dependencies already declared in `package.json`.
- Add a project dependency when its purpose is documented and tests/build remain green.

### Hermes read-only diagnostics

- `hermes --version`, `hermes --help`, and `hermes mcp --help`
- `hermes mcp list` and `hermes mcp test`
- Read Hermes source code and configuration specifications.
- Perform MCP Tool discovery without invoking a Tool.

### JetKVM and Hermes development operations

- Invoke `take_screenshot`.
- Analyze previously saved screenshots, `debug-page.html`, and `debug-page.png`.
- Invoke implemented JetKVM input/unlock tools on the dedicated PC1 for bounded validation.
- Update `~/.hermes/config.yaml`, Hermes allowlists, reload MCP, and invoke allowlisted tools.
- Run non-force `git add`, `git commit`, `git push`, and create branches at meaningful milestones.

## Require explicit user approval

Stop and ask immediately before any operation in this section.

### Git and GitHub mutations

- `git reset`, `git rebase`, or `git clean`
- Any `checkout` or `restore` operation that discards changes
- Repository setting changes, Releases, Issues, or Pull Request mutations

### OS and global environment

- `sudo`, deletion with `rm` or `rmdir`, and `brew install` or `brew uninstall`
- `launchctl`, `defaults write`, system, network, or firewall changes
- Changes to `~/.zshrc` or unrelated user-level configuration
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

During remaining-tasks development, continue through investigation, bounded
real-device validation, correction, and verification without waiting for a
project-level confirmation. Stop only for secrets that cannot be handled
without disclosure, MFA or unavoidable human authentication, an unavoidable
CLI approval, or a credible destructive-data risk. Authentication attempts are
never retried automatically.

## Approval note

This document describes when Codex may judge project work safe to continue without an additional conversational confirmation. It does not grant “auto approve” and cannot override Codex CLI approval controls.

If the UI offers “Yes, and don't ask again...” for a safe read-only command prefix, that choice belongs to the user. Codex must not circumvent or simulate approval.
