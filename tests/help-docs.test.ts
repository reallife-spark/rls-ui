import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"

test("RLS Mobile help snapshot matches its source", () => {
  const result = spawnSync(process.execPath, ["scripts/sync-mobile-help.mjs", "--check"], {
    encoding: "utf8",
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})
