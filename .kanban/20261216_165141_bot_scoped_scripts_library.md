---
title: "Bot-scoped reusable scripts library"
status: idea
priority: medium
created_at: 2026-12-16T16:51:41+07:00
tags:
  - architecture
  - scripts
  - bots
---

# Bot-scoped reusable scripts library

**Target:** Let each Bot own or be assigned a subset of reusable executable scripts (Python, Node, shell, etc.) with a manifest, so deterministic automation does not require a dedicated MCP server per integration. Motivating example: Proton uses a local `cloudflare-dns` script to add DNS records without mounting a full Cloudflare MCP server.

## Concept
- Store scripts in the Bot workspace under `.agents/scripts/<slug>/` with a `manifest.json` (runtime, entrypoint, arguments, required env key names, timeout, mutability).
- Support two layers: a read-only shared baseline registry (pinned) and per-Bot editable copies (copy-on-write fork for adapting examples).
- Expose thin built-in tools for discovery and execution (e.g. `bot_scripts_list`, `bot_scripts_read`, `bot_scripts_run`, `bot_scripts_save`/`fork`) instead of one MCP server per script.
- Skills keep the "how/when" knowledge and reference scripts; scripts hold deterministic code.
- Include scripts in `bot_create` drafts and `bot_import`/export bundles, but keep marketplace-imported scripts inert until explicit user approval.
- Inject only declared environment keys from the host secret store; never print or pass secret values through prompts/arguments.

## Boundaries
- Script: deterministic local workflows, file transforms, CLI wrappers, small-scope automation.
- MCP: external auth/OAuth, long-lived stateful integrations, multi-tool service integrations.
- Skill: procedures, checklists, and guidance.

## Checklist
- [ ] Validate the manual pattern (script + skill in Bot workspace) on Proton's Cloudflare DNS workflow before patching the fork.
- [ ] Decide storage layout and manifest schema (`.agents/scripts/<slug>/manifest.json`).
- [ ] Design safe execution: interpreter allowlist, workspace-scoped cwd, timeouts, output bounds, secret env injection.
- [ ] Add `server/scripts.ts` modeled on `server/skills.ts` (CRUD, enable/disable, path validation).
- [ ] Register `bot_scripts` / `bot_read_script` / `bot_scripts_run` tools in `index.server.ts` and expose management RPC/UI.
- [ ] Carry scripts in `bot_create` and `bot_import`/export bundles as inert data pending user approval.
- [ ] Document the script vs skill vs MCP decision guide.
