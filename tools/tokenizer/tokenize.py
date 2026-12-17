#!/usr/bin/env python3
"""Exact token counting helper for the RLS-UI daemon.

Usage: tokenize.py <tokenizer.json> <tokenizer-id>
Reads UTF-8 text from stdin and prints one JSON object.

The daemon never estimates: a missing tokenizer file or a tokenizer error is
reported as `{"ok": false, "error": ...}` and the caller keeps the capability
absent or returns an error.
"""

from __future__ import annotations

import json
import sys


def main() -> int:
    if len(sys.argv) != 3:
        print(json.dumps({"ok": False, "error": "usage: tokenize.py <tokenizer.json> <tokenizer-id>"}))
        return 2
    path, tokenizer_id = sys.argv[1], sys.argv[2]
    try:
        from tokenizers import Tokenizer
    except Exception as exc:  # pragma: no cover - deployment error
        print(json.dumps({"ok": False, "error": f"tokenizers import failed: {exc}"}))
        return 1
    try:
        raw = sys.stdin.buffer.read()
        text = raw.decode("utf-8")
        tokenizer = Tokenizer.from_file(path)
        tokens = len(tokenizer.encode(text).ids)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)[:300]}))
        return 1
    print(json.dumps({"ok": True, "tokens": tokens, "tokenizer": tokenizer_id}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
