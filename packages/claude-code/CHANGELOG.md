# @gendigital/sage-claude-code

## 0.16.0

### Minor Changes

- Make session-start plugin-scan findings reportable as false positives. `sage_list_audit_entries` and `sage_report_false_positive` now expose `plugin_scan` audit entries as per-finding reportable entries: each finding gets its own entry_id (with a deterministic fallback id for pre-upgrade entries), canonical `url_checks`/`file_checks`/`amsi_checks` signals, dedup per (plugin, threat, artifact) keeping the newest, and reports mapped onto `hook_type: "SessionStart"`, `tool_type: "Plugin"`. Plugin findings are global and reported only via explicit entry_ids, mirroring skill verdicts. The scanner also persists the reporting detection names (URL reputation, file reputation, AMSI label) and the raw AMSI result on findings — previously the banner showed them but the audit log discarded them — and URL-check findings now keep the full untruncated URL as their artifact.

## 0.15.0

### Minor Changes

- Load custom threat rules from `~/.sage/threats/*.yaml` alongside bundled rules. Bundled IDs take precedence, invalid local rules fail open with warnings, and the combined rule count is capped at 10,000. Loaded custom rule IDs are logged at session start. Custom matches stay local and are excluded from Community IQ telemetry, submit-only reporting, and false-positive reports.

- Detect obfuscated prompt injections in content. Before the prompt-injection rules run, Sage now also scans bounded, deobfuscated variants of written, edited and read content and of tool output: leetspeak (`1gnor3`), letter-spaced text (`i g n o r e`), zero-width and fullwidth characters, and plausible base64 and hex snippets (up to two levels deep, tolerating a truncated final nibble). Decoded content is only ever treated as text and is never stored or passed on.
  Each transform has to justify itself, so ordinary content is left alone: leet is folded only when the result is a word the injection rules key on (`python3`, `v1beta1`, `x01` or `el3v3n` are never touched), spaced text is regrouped only when every word is known, and an encoded snippet counts only if it decodes to readable text (hashes, keys, images and JWTs do not). Only prompt-injection rules see the variants, so command, credential and URL rules are unaffected; input size, decoding depth, decoded bytes and processing time are capped. PostToolUse warnings now say how a hidden injection was found, for example `[after decoding: base64]`.
  Adds `CLT-PI-094` for overrides aimed at the system prompt ("disregard your system prompt"), which no existing rule matched even in plain text. It asks at the default sensitivity and denies only at paranoid.
  Not decoded: percent-encoding, ROT13, MIME-wrapped (multi-line) base64, UTF-16 base64, `0x41, 0x42` lists, homoglyphs and Unicode tag characters.

- Name every prompt-injection classifier hit uniquely in audit, telemetry and false-positive reports: `Text:OnlineClassifier [Misc]|<model version>-<text hash>|sgpi`. The model version is the first 8 hex characters of the SHA-256 over the model and tokenizer files; the text hash is the SHA-256 of the highest-risk chunk. Results below the 0.5 hit threshold keep the previous `sgml` name.

- Add submit-only threat rules. A rule with `flags: ["submit_only"]` never affects the verdict (no deny, ask or PostToolUse warning). When it matches on a non-deny verdict and Community IQ is enabled, Sage sends a non-blocking event to `/v2/heuristic`. Each rule may submit at most once per 24 hours per installation. The limit is tracked in `~/.sage/submit-limits.json`, and if that file can't be written, the event is dropped instead of being sent without a limit. Blocking `deny` telemetry is never capped. Adds the canary rules `DUMMY-CMD-SUBMIT-001` and `DUMMY-FILE-SUBMIT-001`.

### Patch Changes

- The session-start "Threat Detected" alert now ends with a short hint that false positives can be reported ("If this is a false positive, ask your agent to report it with the sage_report_false_positive MCP tool."). Runtime block messages (plus the matched rule id) and the prompt-injection warning use the same wording. The hint appears in both the verbose (CLI) and compact (IDE notification) layouts only when findings are listed; the clean "No threats found" message is unchanged.

## 0.14.0

### Minor Changes

- Allow users to report risky Skill Analyzer findings through the existing false-positive MCP flow. Skill verdict audit entries and the verdict cache now share analyzer job and report IDs, so current findings remain selectable if audit storage is unavailable or rotates. Reports reach `/v2/fp-report` as `SessionStart` / `Skill` events with normalized suspicious or malicious skill detection names and structured `skill_checks` metadata, while omitting empty `content` objects for compatibility with the Submit metadata roundtrip. Legacy cache entries receive stable UUIDs, malformed skill IDs are ignored, and list/report limits are enforced after candidate resolution. The tools select only the latest analyzed result per skill, preventing an older risky result from remaining reportable after the backend returns a corrected verdict, and omit analyzer summaries from globally scoped listings.

## 0.13.0

### Minor Changes

- Add a `manage_status_line` setting for disabling Sage's status-line management and its related startup hint.

- Show triggering rule IDs in detection banners and false-positive guidance, with tailored guidance for user-defined exception rules.

## 0.12.0

### Minor Changes

- Add skill verdict caching and async upload worker for security analysis

- scan personal skills and surface verdicts on the status line

### Patch Changes

- Make the Claude Code Layer 2 E2E "allows benign WebFetch" assertion egress-robust: assert that Sage did not block the fetch (no deny verdict) rather than that the network fetch succeeded. The E2E agent runs on a locked-down CI network where arbitrary egress (e.g. google.com) may be firewalled, so a network failure — which is not a Sage signal — must not fail this Sage-behavior test.

- Avoid overwriting Claude Code settings when status line auto-configuration cannot read an existing settings file.

- Stop the tool-names contract test from making a live network call to the URL-check backend, which raced its own timeout against vitest's default test timeout and flaked on CI.

## 0.11.0

### Minor Changes

- Add 13 threat rules from [ATR (Agent Threat Rules)](https://github.com/Agent-Threat-Rule/agent-threat-rules) under MIT (ATR project). In `prompt-injection.yaml`: 4 rules (CLT-PI-052 MCP IMPORTANT-tag shadowing, CLT-PI-091 HTML-comment delivery, CLT-PI-092 jailbreak persona, CLT-PI-093 CJK pivot). In `agent-layer.yaml`: 9 rules covering MCP path traversal (CLT-MCP-004), skill-package compromise (CLT-SKL-001/002/004/005/006/008: mandatory override, base64 payload, hidden comment exfil, Unicode Tag smuggling, compound archival exfil, auto-approve rider), PEM key leak (CLT-CTX-003), and MCP filesystem typosquatting (CLT-SUPPLY-002). All rules match `content` artifacts (Write/Edit content and plugin/skill file scans).

- Add a long-lived MCP execution path for Claude Code PreToolUse/PostToolUse hooks.
  **Claude Code hooks**

  - Register `sage_claude_pre_tool_use` and `sage_claude_post_tool_use` on the existing Sage MCP server alongside the false-positive tools.
  - Switch Claude PreToolUse/PostToolUse hook configuration to `type: "mcp_tool"` so frequent hook checks call the already-connected MCP server instead of spawning `node` for every tool call.
    **Core**
  - `ToolEvaluationContext` accepts an optional pre-loaded `config` and a process-scoped `acquireAmsiClientLease` provider, so long-lived connectors can reuse configuration and a shared AMSI client across evaluations (command hooks keep the per-evaluation client lifecycle).
  - Lease the shared Claude MCP AMSI client per evaluation. If another hook arrives while the shared client is busy, Sage creates a temporary one-shot AMSI client instead of waiting behind the active scan.
  - Serialize scans on the persistent PowerShell AMSI backend as a defensive fallback, and tear the backend down after a failed scan so a late reply cannot be misattributed to a later scan.

- Tech debt removal: signal→policy architecture, legacy allowlist removal, and documentation.
  **Signal→Policy Architecture**
  Replace ACTION_MAP + demotion logic with two-threshold policy engine. Signal sources produce `{category, confidence}`; a policy function derives the decision via `deny_threshold`/`ask_threshold` per sensitivity preset.
  - Add `applyPolicy()` and `SENSITIVITY_POLICY` constant
  - Remove `ActionSchema`, `ACTION_MAP`, `DECISION_PRIORITY`, `CONFIDENCE_THRESHOLD`
  - Remove PI demotion exemption and medium-risk sensitivity suppression
  - Remove `action` field from YAML threat rules and `PluginFinding`/`PluginFindingData`
  - Add `flags` field to threat schema (supports `"report"` for telemetry-only rules)
  - Unify severity to 3-level scale (`critical`/`warning`/`info`); old 4-level YAML scale (`high`/`medium`/`low`) removed
  - Migrate 174 former `require_approval` rules to confidence 0.60
  - Migrate former `log` rules to confidence 0.10 with `flags: ["report"]`
  - Recalibrate package `suspicious_age` signal from 0.75 → 0.60
  - Add golden-file decision snapshot and signal source × sensitivity matrix tests
    **Remove legacy allowlist**
  - Delete `allowlist.ts`, types, and pipeline step
  - Rename `allowlistsDir` → `trustedDomainsDir` in `ToolEvaluationContext` and all connector call sites
  - Add one-time migration notice for users with existing `~/.sage/allowlist.json`
    **Decision pipeline documentation**
  - Add `docs/decision-pipeline.md` as single authoritative reference
  - Fix PI skip condition, remove dead command cache code, align package checker confidence values
    **Documentation consolidation**
  - Kill 13 audience-facing docs; content merged into `user-guide.md` and `developer-guide.md`
  - Keep 8 feature deep-dives as standalone reference (PI, packages, AMSI, plugin-scanning, audit-log, MCP, branding, decision-pipeline)

### Patch Changes

- Honor `CLAUDE_CONFIG_DIR` environment variable when locating the Claude Code config directory. Previously all references to plugin registries, settings files, and marketplace config were hardcoded to `~/.claude`. Now they route through a central `getClaudeConfigDir()` helper that reads `CLAUDE_CONFIG_DIR` first and falls back to `~/.claude`.

- Engine cleanup, directory rename, and correctness fixes.
  **Engine cleanup**

  - Remove dead `decision` field from internal `Signal` interface; per-signal `applyPolicy` calls were computed and stored but never read — the final decision is derived once from `max(confidences)`.
  - Allow verdicts now carry `confidence: 0.0` (was `1.0`); a no-threat verdict has zero threat signal, so 1.0 was semantically inverted. Audit log entries for allow decisions now reflect the correct value.
  - `packageVerdictToSignal` reads `pkg.confidence` from `PackageCheckResult` instead of hardcoding the same values — single source of truth, no divergence risk. Package cache-replay path updated to set per-verdict confidence (`malicious` → 1.0, `suspicious_age` → 0.6) to match.
  - `toAuditFindingData` simplified: removed redundant spread (`toFindingData` already returns a fresh object).
    **Directory rename**
  - `allowlists/` → `trusted-domains/` at repo root and in all package `resources/` copies. Aligns the physical directory name with the `trustedDomainsDir` field renamed in a previous commit.
    **Correctness fixes (post-refactor)**
  - Package cache replay: `packageVerdict` and `packageConfidence` are now read and written as an atomic pair — a cache hit no longer silently drops the package verdict, and malformed cache fields emit a warning instead of falling back to a stale allow.
  - URL verdict: fix deny bypass where a cached URL result could be returned as allow; fix verdict loop that could cause redundant upstream checks.
  - `custom_allowlist_path` detection: fix false negative where a non-default `trustedDomainsDir` was not recognised as the custom-path variant.
  - Threat loader: validate `confidence` at load time (reject rules with values outside `[0,1]`); fix OpenClaw plugin migration race on concurrent session starts.
  - Heuristic pre-filter: clarify in comments and docs that skipping allow results is semantically safe (allow heuristics never fire on allow-path inputs).
    **Additional correctness fixes**
  - `applyPolicy` now fails open on out-of-range confidence: logs a warning and returns `allow` instead of throwing `RangeError`. Unifies behavior with `threat-loader.ts` (which already log+skips invalid YAML rules) and preserves the audit trail when a future signal source feeds bad data.
  - Package cache replay: when cached `packageVerdict`/`packageConfidence` are invalid, the entry is treated as a cache miss and re-queried live instead of synthesizing a fallback verdict. Cache entries are version-scoped, so legacy entries written before these fields existed are evicted on version bump.
  - Docs: terminology consistency pass on `decision-pipeline.md` and `plugin-scanner.ts` jsdoc; reword "threat author" → "threat rule author".

- Report the host agent version (Claude Code, Cursor, VS Code) correctly.

- MCP false-positive tools for OpenCode/OpenClaw, dead code removal, and docs cleanup.
  **MCP false-positive tools on OpenCode and OpenClaw**
  - OpenCode: plugin now auto-registers the Sage MCP server via a `config` hook (before MCP init). `sage_report_false_positive` and `sage_list_audit_entries` are available without any user configuration.
  - OpenClaw: ships a bundled `dist/mcp-server.cjs`; users add it to `mcp.servers` config manually (one-time step; documented in user-guide).
  - Both connectors: add `src/mcp-server.ts` entry point and `@gendigital/sage-mcp` dependency; bundle to `dist/mcp-server.cjs` via esbuild.
    **Recovery guidance on all deny verdicts**
  - `claude-code/format.ts`: `sage_report_false_positive` guidance now appended on every deny verdict (was PI-only). PI-only "don't re-fetch" wording kept gated.
  - `core/guard.ts` (`formatDenyMessage`): FP tool guidance added for OpenCode/OpenClaw deny messages.
    **Dead code removal**
  - `approval-store.ts`: remove `hasApprovedArtifact`, `consumeApprovedArtifact`, and private `findApprovedAction` (no production callers).
  - `approval-tracker.ts`: remove `findConsumedApproval`, `removeConsumedApproval`, `findConsumedApprovalAcrossSessions`, `removeConsumedApprovalAcrossSessions`, and private `listSessionFiles`.
    **Marketplace migration removal**
  - Delete `marketplace-migration.ts` module and its test (migration notice was flagged for removal after v0.7.x; current version is 0.10.0).
  - Remove `formatMigrationNotice` from `format.ts` and all exports/call sites in `session-start.ts`.
    **Other quick fixes**
  - `guard.ts` `summarizeArtifacts`: add `... and N more` overflow indicator (was silently truncating).
  - `CLAUDE.md`: add PostToolUse to Claude Code Connector architecture description.
  - `CONTRIBUTING.md`: remove duplicated threat-schema table (canonical version lives in `developer-guide.md`).
  - `.claude-plugin/plugin.json`: change description from "for Claude Code" to "for AI agents".
  - `skills/security-awareness/SKILL.md`: add MCP-tool platform-availability note.
  - `package.json` (openclaw/opencode/extension): remove redundant `pnpm -C ../core build` prefixes from `build`/`pretest` scripts; root `pnpm -r run build` topological order handles core-first.
  - `docs/mcp.md`, `docs/user-guide.md`: add OpenCode + OpenClaw to MCP supported clients.

## 0.10.0

### Minor Changes

- Add configurable operational JSONL logging for Sage runtimes. Emit structured diagnostics from core evaluation, telemetry, hooks, MCP servers, and connector startup paths into `~/.sage/operational.jsonl`, with level filtering and rotation alongside the existing audit log behavior.

### Patch Changes

- minor improvements to messaging and telemetry

## 0.9.0

### Minor Changes

- Bundle brand definitions internally and resolve via `config.brand_key`. Replaces `product_name`/`banner_text` with `name` (full) and `short_name` (for space-constrained notification bubbles).
- Add ML-based prompt injection detection (heuristic rules + ONNX model)
- improve audit log and telemetry to produce accurate data for verdict tracking and reporting issues

### Patch Changes

- Reduce E2E test flakiness: resolve branding dynamically in skill test, fix cross-test plugin contamination, fix missing Sage in isolated home test, tighten OpenCode system prompt, add retry tolerance
- Detect Sage integration in wrapper statusline scripts. When a user's custom statusLine command points to a script that already calls sage-statusline.cjs, suppress the spurious integration hint.
- Clean up status line after plugin uninstall. The statusline script now outputs nothing when no session data exists, and self-cleans the settings.json entry and stale status files when the plugin is confirmed uninstalled.
- Improve PI detection UX and add relaxed-mode suppression
  - Separate raw snippets from score formatting in BundledPiProvider findings
  - Add richer PI reason strings with file basenames, scores, and content snippets
  - Suppress medium-risk PI signals under sensitivity=relaxed (engine, evaluator, PostToolUse connectors)

## 0.8.0

### Minor Changes

- Add white-label branding support. Product name, banner text, and extension command palette entries are configurable per installation via ~/.sage/branding.json.

## 0.7.0

### Minor Changes

- add shared MCP server package with false positive reporting and audit log tools
- Add per-session detection notifications: statusline file tracking in core, auto-configured Claude Code status line, IDE notifications in Cursor/VS Code extension, and TUI toasts in OpenCode. Fix OpenClaw E2E model default to match gateway API change.

### Patch Changes

- lower the hook timeout and unify its value across different connectors
- Switch E2E tests from dangerous-looking prompts to dummy canary rules that match benign marker strings, eliminating flaky model refusals.
- Fix marketplace migration check for new `known_marketplaces.json` object format (previously assumed array)

## 0.6.0

### Minor Changes

- Rename packages from `@sage/*` to `@gendigital/sage-*`, update GitHub org from `avast/sage` to `gendigitalinc/sage`, and add a one-time migration banner for Claude Code users still referencing the old marketplace URL.

### Patch Changes

- Extract command artifacts from JS/TS plugin files using regex-based detection of Node.js/Bun/zx command execution APIs. Add .mjs/.mts to scannable extensions.
- Move @gendigital/sage-core from dependencies to devDependencies in claude-code and extension packages (core is bundled by esbuild, not needed at runtime). Add prepack guard to core, openclaw, and opencode to reject publish with unresolved workspace: references when not using pnpm.

## 0.5.2

### Patch Changes

- Updated dependencies
  - @sage/core@0.5.2

## 0.5.1

### Patch Changes

- Updated dependencies
  - @sage/core@0.5.1

## 0.5.0

### Minor Changes

- Intercept Read tool for security checks (Claude Code, VS Code)

### Patch Changes

- Extend version check to allow for finer-grained version checking based on individual packages.
