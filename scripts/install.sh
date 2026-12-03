#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOME_DIR="${HOME}"

# Resolve real Node binary
NODE_BIN=""
if command -v asdf >/dev/null 2>&1; then
  NODE_BIN="$(asdf which node 2>/dev/null || true)"
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node || true)"
  if [ -n "$NODE_BIN" ] && command -v readlink >/dev/null 2>&1; then
    RESOLVED="$(readlink -f "$NODE_BIN" 2>/dev/null || true)"
    [ -n "$RESOLVED" ] && [ -x "$RESOLVED" ] && NODE_BIN="$RESOLVED"
  fi
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "Error: node not found (requires Node.js >= 18)." >&2
  exit 1
fi

echo "Project: $PROJECT_DIR"
echo "Node:    $NODE_BIN ($("$NODE_BIN" -v))"

# 1. Install devDependencies (TypeScript) if missing & build
if [ ! -x "$PROJECT_DIR/node_modules/.bin/tsc" ]; then
  echo "Installing TypeScript devDependencies..."
  (cd "$PROJECT_DIR" && NODE_OPTIONS=--dns-result-order=ipv4first npm install)
fi

echo "Building TypeScript (backend + web)..."
(cd "$PROJECT_DIR" && "$NODE_BIN" "$PROJECT_DIR/scripts/build.mjs")

chmod +x "$PROJECT_DIR/bin/pix" "$PROJECT_DIR/scripts/install.sh"

# 2. Install CLI wrapper in ~/.local/bin/pix
BIN_DIR="$HOME_DIR/.local/bin"
BIN_WRAPPER="$BIN_DIR/pix"
mkdir -p "$BIN_DIR"
cat >"$BIN_WRAPPER" <<EOF
#!/usr/bin/env bash
exec "$NODE_BIN" "$PROJECT_DIR/bin/pix" "\$@"
EOF
chmod +x "$BIN_WRAPPER"
echo "Installed CLI wrapper: $BIN_WRAPPER"

case ":${PATH}:" in
  *":$BIN_DIR:"*) ;;
  *) echo "Note: $BIN_DIR is not in your PATH. Add it to your shell profile." ;;
esac

# 3. Delegate skill linking & optional Linux systemd unit to built-in `pix setup`
"$NODE_BIN" "$PROJECT_DIR/bin/pix" setup "$@"

# 4. Initialize git repo if missing
if [ ! -d "$PROJECT_DIR/.git" ]; then
  git -C "$PROJECT_DIR" init -q
  echo "Initialized git repository in $PROJECT_DIR"
fi

echo "Done! Run 'pix status' or 'pix show <image>' to start."
