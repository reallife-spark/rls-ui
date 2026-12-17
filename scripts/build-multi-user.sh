#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

backup="$(mktemp)"
cp config/daemon.json "$backup"
trap 'cp "$backup" config/daemon.json; rm -f "$backup"' EXIT

python3 - <<'PY'
import json
from pathlib import Path

path = Path("config/daemon.json")
data = json.loads(path.read_text(encoding="utf-8"))
data["enabled"] = True
data["baseUrl"] = "."
path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
PY

npx vite build --outDir dist-multi-user --emptyOutDir
echo "multi-user build: dist-multi-user/ (daemon enabled, baseUrl '.')"
