package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var usernamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{2,31}$`)

func validUsername(value string) bool {
	return usernamePattern.MatchString(value)
}

func joinWithin(root, name string) (string, error) {
	cleanRoot := filepath.Clean(root)
	candidate := filepath.Join(cleanRoot, name)
	if candidate != cleanRoot && !strings.HasPrefix(candidate, cleanRoot+string(os.PathSeparator)) {
		return "", fmt.Errorf("path escapes root: %q", name)
	}
	return candidate, nil
}

func provisionUserHome(cfg *AuthConfig, username, displayName string) error {
	if !validUsername(username) {
		return fmt.Errorf("invalid username")
	}
	if strings.TrimSpace(displayName) == "" {
		return fmt.Errorf("display name is required")
	}
	unitRoot := filepath.Join(cfg.UsersRoot, username)
	homeRoot := filepath.Join(unitRoot, "home")
	if entries, err := os.ReadDir(homeRoot); err == nil && len(entries) > 0 {
		return fmt.Errorf("workspace already exists: %s", homeRoot)
	} else if err != nil && !os.IsNotExist(err) {
		return err
	}
	if err := os.MkdirAll(unitRoot, 0o700); err != nil {
		return fmt.Errorf("create workspace: %w", err)
	}
	for _, dir := range []string{"repos", "remotes", "state"} {
		if err := os.MkdirAll(filepath.Join(unitRoot, dir), 0o700); err != nil {
			return fmt.Errorf("create %s: %w", dir, err)
		}
	}
	if err := copyTemplate(cfg.TemplateRoot, homeRoot); err != nil {
		return fmt.Errorf("copy template: %w", err)
	}
	if err := writeIdentityFiles(homeRoot, unitRoot, username, displayName); err != nil {
		return fmt.Errorf("write identity files: %w", err)
	}
	if err := patchOpenCodeConfig(homeRoot); err != nil {
		return fmt.Errorf("patch opencode config: %w", err)
	}
	if err := writeSelfContainedHook(homeRoot); err != nil {
		return fmt.Errorf("write hook: %w", err)
	}
	if err := os.MkdirAll(filepath.Join(homeRoot, ".worktrees"), 0o700); err != nil {
		return err
	}
	if err := initGitHome(homeRoot, unitRoot, username, displayName); err != nil {
		return fmt.Errorf("init git: %w", err)
	}
	return nil
}

func copyTemplate(src, dst string) error {
	if _, err := os.Stat(src); err != nil {
		return fmt.Errorf("template unavailable: %w", err)
	}
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		if rel == "." {
			return os.MkdirAll(dst, 0o700)
		}
		if info.IsDir() {
			switch info.Name() {
			case ".git", "node_modules", "dist", ".venv", ".worktrees", "__pycache__":
				return filepath.SkipDir
			}
			return os.MkdirAll(filepath.Join(dst, rel), 0o700)
		}
		target := filepath.Join(dst, rel)
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			link, err := os.Readlink(path)
			if err != nil {
				return err
			}
			return os.Symlink(link, target)
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(target, data, info.Mode().Perm())
	})
}

func writeFile(path, content string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(content), 0o644)
}

func writeIdentityFiles(homeRoot, unitRoot, username, displayName string) error {
	agents := fmt.Sprintf(`# %s's Home — agent instructions

This is %s's private Home repo. Start sessions here; work in the repo that owns the
code. The numbered spine is canonical.

- %s/00_System/ — steering, context, index, log.
- %s/01_Inbox/ — unprocessed inputs.
- %s/02_Daily/ — session records, PLAN.md, hot.md.
- %s/03_Sources/ — immutable accepted sources.
- %s/04_Evergreen/ — durable notes.
- %s/05_Knowledge/ — MEMORY.md, glossary, docs.
- %s/06_Projects/ — projects owned by this Home.
- %s/07_Archives/ — superseded material.

Child repos live under %s/repos/. List them in 00_System/repo-map/index.md.
Canonical root names are relative symlinks into the numbered directories.

## Checks

Run ./scripts/check.sh before reporting done. The pre-push hook runs it automatically.
There is no shared Home dispatcher and no remote: this is a local-only Home.

## Working rules

- Write session detail to 02_Daily/YYYY-MM-DD.md; append to 00_System/log.md when a step advances.
- Keep repo-specific docs, plans and instructions in this Home.
- Use one worktree per feature: .worktrees/.
- Do not commit secrets; reference paths only.
- Do not commit unless the owner asks.
`, displayName, displayName, homeRoot, homeRoot, homeRoot, homeRoot, homeRoot, homeRoot, homeRoot, homeRoot, unitRoot)

	context := fmt.Sprintf(`# CONTEXT — %s's Home

You are in %s's private Home repo at %s.

Read AGENTS.md, then the numbered spine. Child repos live under %s/repos/ and are
listed in 00_System/repo-map/index.md. This Home is local-only; there is no forge
remote by default.
`, displayName, displayName, homeRoot, unitRoot)

	mission := fmt.Sprintf(`# Mission

Give %s one private Home repo for plans, notes, sessions and pointers to their own
repos, with the same numbered-spine pattern as the owner's Home.
`, displayName)

	intent := `# Intent

- Start sessions in this Home.
- Keep the numbered spine 00_System/ through 07_Archives/.
- Keep child code and git history in repos/.
- Keep one canonical path per repo in 00_System/repo-map/.
- Run ./scripts/check.sh after structural changes.
- Do not write secrets; reference paths only.
`

	memory := `# Session Memory

> Standing state only. Replace, never append.

Updated: never

## Plan cursor

- 02_Daily/PLAN.md — no active plan yet.

## Durable facts

- This is a local-only Home; no forge remote is configured by default.

## Blockers

- None.
`

	plan := `---
title: Home plan
updated: never
current: done
---

# Home — Active Plan

> Single source of truth for multi-step work. The current: cursor names the step.

## Next

No active step. Add one when a task needs a plan.
`

	hot := "# Hot\n\nNo recent activity yet.\n"
	glossary := fmt.Sprintf(`# Glossary

- **Home**: this local-only repository at %s.
- **Child repo**: a repository under %s/repos/.
- **Spine**: the numbered 00_System/ through 07_Archives/ layout.
`, homeRoot, unitRoot)

	files := map[string]string{
		filepath.Join(homeRoot, "00_System", "AGENTS.md"):  agents,
		filepath.Join(homeRoot, "00_System", "CONTEXT.md"): context,
		filepath.Join(homeRoot, "00_System", "MISSION.md"): mission,
		filepath.Join(homeRoot, "00_System", "INTENT.md"):  intent,
		filepath.Join(homeRoot, "05_Knowledge", "MEMORY.md"): memory,
		filepath.Join(homeRoot, "02_Daily", "PLAN.md"):       plan,
		filepath.Join(homeRoot, "02_Daily", "hot.md"):        hot,
		filepath.Join(homeRoot, "05_Knowledge", "GLOSSARY.md"): glossary,
	}
	for path, content := range files {
		if err := writeFile(path, content); err != nil {
			return err
		}
	}

	repoMap := fmt.Sprintf(`# Repo map

This Home is at %s. Child repos live under %s/repos/ and are cloned or created there.

| Name | Local path | Role | First read |
|---|---|---|---|
| home | %s | Home repo | `+"`AGENTS.md`"+` |

Add a row for each child repo. Keep one canonical path per repo.
`, homeRoot, unitRoot, homeRoot)
	if err := writeFile(filepath.Join(homeRoot, "00_System", "repo-map", "index.md"), repoMap); err != nil {
		return err
	}
	if err := writeFile(filepath.Join(homeRoot, "00_System", "repo-map", "local.md"), "# Local repos\n\nNo child repos yet.\n"); err != nil {
		return err
	}
	giteaIndex := "# Forge index\n\nThis Home is local-only. No Gitea or GitHub remote is configured by default.\n"
	if err := writeFile(filepath.Join(homeRoot, "00_System", "gitea-index.md"), giteaIndex); err != nil {
		return err
	}
	vaultAgent := `# Vault agent — local-only write discipline

- Work in the repo that owns the task.
- Keep child code and history under ../repos/.
- Write session detail to 02_Daily/YYYY-MM-DD.md.
- Do not copy secrets into this Home.
- Run ./scripts/check.sh after structural changes.
`
	if err := writeFile(filepath.Join(homeRoot, "00_System", "vault-agent.md"), vaultAgent); err != nil {
		return err
	}
	return nil
}

func patchOpenCodeConfig(homeRoot string) error {
	path := filepath.Join(homeRoot, ".opencode", "opencode.jsonc")
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	var config map[string]any
	if err := json.Unmarshal(data, &config); err != nil {
		return err
	}
	config["worktree"] = map[string]any{"directory": ".worktrees"}
	out, err := json.MarshalIndent(config, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(out, '\n'), 0o644)
}

func writeSelfContainedHook(homeRoot string) error {
	hook := `#!/usr/bin/env sh
set -eu
cd "$(git rev-parse --show-toplevel)"
exec ./scripts/check.sh
`
	path := filepath.Join(homeRoot, ".githooks", "pre-push")
	if err := writeFile(path, hook); err != nil {
		return err
	}
	return os.Chmod(path, 0o755)
}

func initGitHome(homeRoot, unitRoot, username, displayName string) error {
	run := func(args ...string) error {
		command := exec.Command("git", args...)
		command.Dir = homeRoot
		command.Env = append(os.Environ(), "GIT_AUTHOR_NAME="+displayName, "GIT_AUTHOR_EMAIL="+username+"@localhost", "GIT_COMMITTER_NAME="+displayName, "GIT_COMMITTER_EMAIL="+username+"@localhost")
		output, err := command.CombinedOutput()
		if err != nil {
			return fmt.Errorf("git %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(string(output)))
		}
		return nil
	}
	if err := run("init", "-b", "main"); err != nil {
		return err
	}
	if err := run("config", "user.name", displayName); err != nil {
		return err
	}
	if err := run("config", "user.email", username+"@localhost"); err != nil {
		return err
	}
	if err := run("config", "core.hooksPath", ".githooks"); err != nil {
		return err
	}
	if err := run("add", "-A"); err != nil {
		return err
	}
	if err := run("commit", "-m", "init: "+displayName+" Home"); err != nil {
		return err
	}
	remote := filepath.Join(unitRoot, "remotes", "home.git")
	if err := os.MkdirAll(filepath.Dir(remote), 0o700); err != nil {
		return err
	}
	if err := exec.Command("git", "init", "--bare", remote).Run(); err != nil {
		return err
	}
	if err := run("remote", "add", "origin", remote); err != nil {
		return err
	}
	return run("push", "-u", "origin", "main")
}

func archiveWorkspace(homeRoot string) error {
	unitRoot := filepath.Dir(homeRoot)
	if _, err := os.Stat(unitRoot); err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	archive := fmt.Sprintf("%s.archive-%s", unitRoot, time.Now().UTC().Format("20060102T150405Z"))
	return os.Rename(unitRoot, archive)
}
