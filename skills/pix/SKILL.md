---
name: pix
description: Show images to the user through the shared multi-agent browser gallery (`pix` CLI, HTTP on 0.0.0.0 with real-time SSE, multi-agent tabs, long-image scrolling, light/dark theme, one-click copy of image names). Use whenever you are about to show, hand over, or point the user at images — screenshots, rendered charts, generated pictures, before/after comparisons, "给我看看截图", "发图看看", "show me the screenshot", "let me see the images" — instead of printing local file paths.
---

# pix: shared multi-agent image gallery

The user views images in one shared browser gallery (each agent gets its own tab), never by opening local paths: hand them the **URL** and image **names**, never local filesystem paths.

> If `pix` is not installed yet on the current machine, install it in one command:
> `npm install -g github:fingergohappy/pix && pix setup`

## 1. Publish images

```bash
pix show [--title "短标题"] <image-or-dir> [<image-or-dir> ...]
```

- Arguments are image files or directories (non-recursive, sorted by filename). Page order matches argument order.
- **Auto-start & multi-agent isolation**: The first `pix show` automatically starts the shared background server. Each agent automatically binds to its own tab via conversation/session/pane identity (`ANTIGRAVITY_CONVERSATION_ID`, `CLAUDE_SESSION_ID`, `TMUX_PANE`, etc.), so repeated `pix show` calls update **your own tab** in real time (SSE) without overwriting other agents' tabs.
- **Append instead of replace**: `pix add <image-or-dir...>` adds images to your existing tab.
- **Multiple tabs from one agent**: pass `--tab <name>` (or `--new`) to open/update a separate named tab (e.g. `pix show --tab checkout --title "支付流程" a.png b.png`).
- Stdout prints `tab:`, `title:`, `url:` lines (LAN / Tailscale + localhost, deep-linked to `?tab=<id>`), and `images (N):` names (strictly path-free). Exit code 1 means no image was found: fix paths and rerun.

## 2. Reply to the user

Keep your reply **path-free** (no absolute paths, no `~/...`, no scratchpad directories):

- Share the `url:` lines from stdout (LAN address first; include Tailscale `100.x` if present).
- List the image names in page order, with a one-line note on what each shows when helpful.
- Controls in one line: `← / →` 切图，`[ / ]` 切标签页，长图支持原生滚轮/拖拽滚动，`Ctrl+滚轮` 或 `1:1 / 适配` 缩放，「复制名称」或 `C` 键复制当前图片名，`T` 切浅/深主题，`B` 切图片底色。

When the user later refers to an image by its copied name, map it back to the file yourself.

## 3. Rules for concurrent agents

- **Never run `pix stop`** unless the user explicitly asks to shut down the shared server.
- To close only your own tab when asked, run `pix rm` (or `pix rm <tab-id>`).
- Use `pix tabs` to inspect active tabs and `pix status` to check server health.
