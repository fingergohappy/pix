# pix

Cross-platform, zero-runtime-dependency shared multi-agent image gallery server built with Node.js + TypeScript.

Show screenshots, charts, and generated images from multiple concurrent AI agents (Claude Code, Codex, Antigravity, OpenCode, or human terminals) in **one shared browser gallery** — each agent automatically gets its own tab with real-time SSE updates, native long-image scrolling, light/dark themes, and zero local path exposure.

---

## Quick Install

### One-Command Install via npm (Recommended)

Requires Node.js >= 18. Works on Linux, macOS, WSL, headless SSH servers, and Windows:

```bash
npm install -g github:fingergohappy/pix && pix setup
```

What `pix setup` does:
- Links the bundled agent skill (`skills/pix/SKILL.md`) into any detected agent skill directories (`~/.claude/skills`, `~/.gemini/config/skills`, `~/.codex/skills`, `~/.agents/skills`). Use `pix setup --all` to create and link all four, or `pix setup --target <dir>` for a custom directory.
- On Linux with an active `systemd --user` session, installs an on-demand `~/.config/systemd/user/pix.service` unit. On macOS, containers, headless SSH Linux without user systemd, or Windows, `pix` automatically uses its built-in detached background daemon.

### Quick Install for AI Agents

On any new machine, paste this one line into Claude Code / Codex / Antigravity:

```text
Install pix from https://github.com/fingergohappy/pix by running `npm install -g github:fingergohappy/pix && pix setup`, then verify with `pix --help`.
```

### Skill-Only Install (`skills` CLI)

```bash
npx skills add fingergohappy/pix
```

### From Source (Local Development)

```bash
git clone https://github.com/fingergohappy/pix.git
cd pix
./scripts/install.sh
```

---

## Why `pix`?

- **1 Agent = 1 Tab on One Shared Port (`:8765`)**: No more overwriting another agent's screenshots or juggling random ports. Keep one browser tab bookmarked (`http://<LAN>:8765/`).
- **Zero-Memory Automatic Tab Binding**: Repeated `pix show` calls automatically reuse the calling agent's own tab via stable identity resolution:
  1. Explicit `--tab <id>` (or `PIX_TAB`) — lets a single agent open multiple independent tabs
  2. Conversation / session env vars (`ANTIGRAVITY_CONVERSATION_ID`, `CLAUDE_SESSION_ID`, `CODEX_THREAD_ID`)
  3. Terminal / pane env vars (`TMUX_PANE`, `KITTY_WINDOW_ID`, `WEZTERM_PANE`, `ITERM_SESSION_ID`, `SSH_TTY`)
  4. Fallback to working directory (`cwd`)
- **Real-Time Push (SSE)**: Browser updates in milliseconds via `/api/events`. When a background agent publishes new images, its tab lights up with a subtle unread dot and clickable toast without stealing focus from what you are currently viewing.
- **Strict Read / Write Security Boundary**:
  - Control commands (`publish`, `open`, `close`, `clear`, `shutdown`) listen **only** on a `0600` local Unix domain socket (`$XDG_RUNTIME_DIR/pix/daemon.sock` or `/tmp/pix-<uid>/daemon.sock`) or Windows Named Pipe.
  - The `0.0.0.0:8765` HTTP viewer is strictly read-only for images, serves by tab ID + index (zero local filesystem paths ever reach the browser or CLI stdout), and sets `Content-Security-Policy: script-src 'none'` + `X-Content-Type-Options: nosniff` on every image response.
- **Built for Real Screenshots**:
  - Automatic vertical & horizontal long-image detection with native scrollbars, plain-wheel horizontal scrolling on wide-only images, `Shift + Wheel` horizontal scroll, `Ctrl + Wheel` / pinch cursor-anchored zoom, `1:1` / `适配` toggle, and drag-to-pan.
  - Light & Dark themes (`T`, persisted in `localStorage`) + independent image frame backing (`B`: `自动` / `棋盘` / `深底` / `浅底`) for inspecting transparent PNG/SVG assets.
  - One-click filename copy (`C`) with automatic fallback for non-HTTPS LAN URLs.
- **Tiny Footprint**: Zero runtime npm dependencies (`dependencies: {}`), streams images from disk on demand (~22 MB RSS idle, 0% CPU), auto-expires idle tabs after 24 hours.

---

## CLI Reference

```bash
# Publish / replace images in your tab (auto-starts shared server)
pix show [--title "登录页对比"] a.png b.png
pix show ./screenshots/

# Append images to your existing tab
pix add c.png

# Open/update a separate named tab from the same agent
pix show --tab checkout --title "支付流程" step1.png step2.png

# Always allocate a fresh tab
pix show --new shot.png

# Pre-allocate a tab ID (stays hidden in browser until images are pushed)
pix open [--tab my-id] [--title "待截图"]

# Inspect & manage tabs
pix tabs [--json]
pix rm [tab-id]       # Close your own tab or a specific tab (server keeps running)
pix clear             # Close all tabs (server keeps running)

# Server management (for humans; agents should not run `pix stop`)
pix status [--json]
pix start | stop | restart
pix logs [-n 50]

# Setup & uninstall
pix setup [--all] [--no-systemd] [--no-skills] [--target <dir>]
pix uninstall
```

---

## Keyboard Shortcuts

| Key | Action |
|---|---|
| `←` / `→` / `a` / `d` / `h` / `l` | Previous / next image |
| `[` / `]` | Previous / next tab |
| `C` / `Y` | Copy current image filename |
| `0` / `1` | Fit to viewport / `1:1` actual pixels |
| `+` / `-` / `Ctrl + Wheel` / Double-click | Zoom in / out / toggle zoom |
| `Shift + Wheel` | Horizontal scroll (plain wheel also scrolls wide-only images) |
| `B` | Cycle image backing (`自动` / `棋盘` / `深底` / `浅底`) |
| `T` | Toggle Light / Dark theme |
| `Home` / `End` | First / last image |

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PIX_PORT` | `8765` | HTTP viewer port (scans `+0..+49` if occupied) |
| `PIX_HOST` | `0.0.0.0` | HTTP bind host |
| `PIX_TTL_HOURS` | `24` | Auto-expire idle tabs after N hours (`0` disables) |
| `PIX_MAX_TABS` | `30` | Maximum concurrent tabs retained |
| `PIX_STATE_DIR` | `$XDG_RUNTIME_DIR/pix` or `/tmp/pix-<uid>` | Control socket, lock, and PID directory |
| `PIX_CACHE_DIR` | `~/.cache/pix` | Persisted `tabs.json` and `daemon.log` directory |
| `PIX_NO_SYSTEMD` | unset | Set `1` to force built-in detached daemon on Linux |

---

## Update & Uninstall

```bash
# Update to latest from GitHub
npm install -g github:fingergohappy/pix && pix setup

# Uninstall
pix uninstall
npm uninstall -g @fingergohappy/pix
```

## License

[MIT](LICENSE)
