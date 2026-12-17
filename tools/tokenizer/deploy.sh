#!/usr/bin/env bash
# Deploy the exact tokenizer backend for the RLS-UI daemon (rls-ui #28).
# Run from the repo root with root privileges: sudo tools/tokenizer/deploy.sh
set -euo pipefail

DEST="${RLS_TOKENIZER_DIR:-/opt/rls-ui/tokenizer}"
CONFIG="${RLS_DAEMON_CONFIG:-/etc/rls-ui/daemon.json}"
TOKENIZER_URL="${RLS_TOKENIZER_URL:-https://huggingface.co/Qwen/Qwen3-Coder-30B-A3B-Instruct/resolve/main/tokenizer.json}"
TOKENIZER_ID="${RLS_TOKENIZER_ID:-Qwen/Qwen3-Coder-30B-A3B-Instruct}"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ "$(id -u)" -ne 0 ]; then
  echo "run with sudo: sudo $0" >&2
  exit 1
fi
if [ ! -f "$CONFIG" ]; then
  echo "daemon config not found: $CONFIG" >&2
  exit 1
fi

install -d -m 0755 "$DEST" "$DEST/qwen3-coder"
install -m 0644 "$here/tokenize.py" "$DEST/tokenize.py"
install -m 0644 "$here/requirements.txt" "$DEST/requirements.txt"

if [ ! -x "$DEST/.venv/bin/python" ]; then
  python3 -m venv "$DEST/.venv"
fi
"$DEST/.venv/bin/pip" install --quiet --disable-pip-version-check -r "$DEST/requirements.txt"

if [ ! -s "$DEST/qwen3-coder/tokenizer.json" ]; then
  echo "downloading Qwen3-Coder tokenizer..." >&2
  curl -fsSL -o "$DEST/qwen3-coder/tokenizer.json.part" "$TOKENIZER_URL"
  mv "$DEST/qwen3-coder/tokenizer.json.part" "$DEST/qwen3-coder/tokenizer.json"
fi

cp -p "$CONFIG" "$CONFIG.bak-$(date +%Y%m%d-%H%M%S)"
python3 - "$CONFIG" "$DEST" "$TOKENIZER_ID" <<'PY'
import json
import sys

path, dest, tokenizer_id = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, encoding="utf-8") as handle:
    config = json.load(handle)
config["tokenize"] = {
    "python": f"{dest}/.venv/bin/python",
    "helper": f"{dest}/tokenize.py",
    "models": {
        "qwen3-coder-30b-262k": "qwen3-coder",
        "qwen3-coder-30b-65k": "qwen3-coder",
        "qwen3-coder-30b-a3b-131k": "qwen3-coder",
        "qwen3-coder-30b": "qwen3-coder",
    },
    "tokenizers": {
        "qwen3-coder": {
            "path": f"{dest}/qwen3-coder/tokenizer.json",
            "id": tokenizer_id,
        }
    },
}
with open(path, "w", encoding="utf-8") as handle:
    json.dump(config, handle, indent=2)
    handle.write("\n")
PY

echo "tokenizer backend installed at $DEST"
echo "next: sudo systemctl restart rls-daemon"
echo "check: curl -s http://127.0.0.1:8787/health"
