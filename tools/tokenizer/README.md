# Exact tokenizer backend

`tokenize.py` is the model-aware exact token counter behind the daemon's
`POST /api/tokenize` (rls-ui #28). It wraps HuggingFace `tokenizers` so the
daemon reports real BPE counts for configured models; it never estimates.

## Contract

```
POST /api/tokenize
{"model":"agx64/qwen3-coder-30b-262k","text":"hello","provider":"agx64","repo":"home"}
-> 200 {"ok":true,"tokens":1,"tokenizer":"Qwen/Qwen3-Coder-30B-A3B-Instruct","model":"qwen3-coder-30b-262k","bytes":5,"chars":5}
-> 400 {"ok":false,"error":"unsupported model: ..."}
-> 502 {"ok":false,"error":"tokenizer failed: ..."}
```

`GET /health` advertises `tokenize` only when the helper, Python and at least
one tokenizer file exist. When the capability is absent the mobile and browser
clients show `unavailable`; no heuristic count is ever presented as exact.

## Deploy (raxxar)

```bash
sudo tools/tokenizer/deploy.sh
sudo systemctl restart rls-daemon
curl -s http://127.0.0.1:8787/health
curl -s -X POST -H 'Content-Type: application/json' \
  -d '{"model":"qwen3-coder-30b-262k","text":"hello world"}' \
  http://127.0.0.1:8787/api/tokenize
```

The deployed paths are `/opt/rls-ui/tokenizer/tokenize.py`, the venv at
`/opt/rls-ui/tokenizer/.venv`, and tokenizer files under
`/opt/rls-ui/tokenizer/<family>/tokenizer.json`. `/etc/rls-ui/daemon.json`
carries the model map.

## Models

Only models with a verified tokenizer are mapped. Qwen3-Coder uses
`Qwen/Qwen3-Coder-30B-A3B-Instruct` (`tokenizer.json`, 151,643-token BPE). Add a
family only after confirming its tokenizer file; unmapped models stay
unavailable by design.
