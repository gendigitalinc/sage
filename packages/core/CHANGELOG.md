# @gendigital/sage-core

## 0.16.0

### Minor Changes

- Make session-start plugin-scan findings reportable as false positives. `sage_list_audit_entries` and `sage_report_false_positive` now expose `plugin_scan` audit entries as per-finding reportable entries: each finding gets its own entry_id (with a deterministic fallback id for pre-upgrade entries), canonical `url_checks`/`file_checks`/`amsi_checks` signals, dedup per (plugin, threat, artifact) keeping the newest, and reports mapped onto `hook_type: "SessionStart"`, `tool_type: "Plugin"`. Plugin findings are global and reported only via explicit entry_ids, mirroring skill verdicts. The scanner also persists the reporting detection names (URL reputation, file reputation, AMSI label) and the raw AMSI result on findings — previously the banner showed them but the audit log discarded them — and URL-check findings now keep the full untruncated URL as their artifact.

### Patch Changes

- Reduce credential-rule false positives with filename boundaries and RHS-start checks that avoid treating leading variable expansions or command substitutions as literal values. Restrict Git deletion detection to the metadata directory, wildcard contents and core metadata targets rather than arbitrary child-file cleanup. Preserve rule confidences and independent dangerous-command and literal-key detection.
  Preserve equivalent Git wildcard targets, credential operands adjacent to shell redirections/backticks and PowerShell source-list commas. Check every exported assignment independently and retain ANSI-C quoting and literal dollar-prefixed values while still ignoring real expansion prefixes.
  Share the transfer/archive credential-file vocabulary, documenting the intentionally narrower legacy read scope. Retain detection for trailing-star credential globs, redundant Git path segments/separators, and extensionless globs selecting Git metadata while excluding named checkpoint cleanup.
  Keep submodule and linked-worktree metadata (`.git/modules`, `.git/worktrees`, and their descendants) protected from deletion.

- Reduce Windows command false positives by requiring exact root/critical deletion targets, immediate same-file download execution, and actual PowerShell host switches for encoded commands and hidden windows. Preserve rule identities and confidence levels.
  Keep command-position scanning responsive on repeated shell dispatches and preserve recognized executable wrappers and simple environment assignments. Keep ordinary download redirections within the command and recognize quoted SSH remote execution without treating option values or printed text as commands.

## 0.15.0

### Minor Changes

- Add the pi connector (`@gendigital/sage-pi`), an extension that guards pi `tool_call` events for `bash`, `powershell`, `write`, `edit`, `read`, `grep`, `find`, `ls`, `web_search`, and `url_context`, including tool calls issued from codemode scripts. It ships as a single CommonJS bundle with a `pi.extensions` manifest, so it loads via `pi install` or `pi -e`.
  The pi connector incorporates the pi-specific features of vaclavbelak/pi-sage: tool paths are resolved the way pi resolves them (`@`, `~`, `ctx.cwd`); tool output from `read`, `bash`, and `url_context` is scanned on `tool_result`; approved actions get a note pointing at `~/.sage/exceptions.json`; the status line (`ctx.ui.setStatus("sage", text)`, not a footer) shows blocked/flagged counts and fresh risky-skill findings when `manage_status_line` is on; loaded extensions, packages, and skills are scanned at session start; and the Sage MCP server (`sage_report_false_positive`, `sage_list_audit_entries`) is registered via `pi.registerMcpServer`. pi's runtime version is read from the installed `@earendil-works/pi-coding-agent` package.json (pi exports only `import`, so the package cannot be required).
  The shared handler is **not** in core. `@gendigital/sage-hook-host` exports `registerHookHandlers` (with `HookHostAPI`, `HookUI`, `HookToolMapping`, and `HookHandlerExtensions`): host registration and the verdict-to-hook-result mapping used by the pi and Oh My Pi connectors only. OpenClaw, OpenCode, and Claude Code are unaffected — they keep their own hook shapes and call `guardToolCall` directly. Core only adds `"pi"` and `"omp"` to `AgentRuntime` and the small shared helper those connectors already needed (`formatAskBlockMessage`). The handler forwards `agentRuntime`, `hookType`, and the event `toolCallId` into the audit entry, calls `confirm(title, message)` and `setStatus(key, text)`, sets the idle status line from the `session_start` and `agent_start` handlers, drops the pending approval on a declined, no-UI, or failed prompt, and runs a 5-minute `unref`'d approval sweep (a private helper in hook-host, not a core export) that is intentionally **not** cleared on `session_shutdown` (one handler serves every session). `HookHandlerExtensions` lets a connector add a `tool_result` handler, an approval callback, and its own status rendering. `tool_result` reuses the connector's `mapToolCall`, so an OMP URL `read` stays `WebFetch` and still gets the medium-risk prompt-injection warning. Until the follow-up WebFetch pre-scan lands in core, `url_context` pre-tool PI scanning covers the first URL only; the mapping still sets `url` to that first URL so the audit summary is not empty. OMP multi-file edits are checked for package manifests on the first path only — the core union fix was reverted from this PR and is the same follow-up. `findPiWarningInAuditLog` still matches on tool call id only (ids are unique per session); a session-id filter is also deferred to that core follow-up.

- Load custom threat rules from `~/.sage/threats/*.yaml` alongside bundled rules. Bundled IDs take precedence, invalid local rules fail open with warnings, and the combined rule count is capped at 10,000. Loaded custom rule IDs are logged at session start. Custom matches stay local and are excluded from Community IQ telemetry, submit-only reporting, and false-positive reports.

- Detect obfuscated prompt injections in content. Before the prompt-injection rules run, Sage now also scans bounded, deobfuscated variants of written, edited and read content and of tool output: leetspeak (`1gnor3`), letter-spaced text (`i g n o r e`), zero-width and fullwidth characters, and plausible base64 and hex snippets (up to two levels deep, tolerating a truncated final nibble). Decoded content is only ever treated as text and is never stored or passed on.
  Each transform has to justify itself, so ordinary content is left alone: leet is folded only when the result is a word the injection rules key on (`python3`, `v1beta1`, `x01` or `el3v3n` are never touched), spaced text is regrouped only when every word is known, and an encoded snippet counts only if it decodes to readable text (hashes, keys, images and JWTs do not). Only prompt-injection rules see the variants, so command, credential and URL rules are unaffected; input size, decoding depth, decoded bytes and processing time are capped. PostToolUse warnings now say how a hidden injection was found, for example `[after decoding: base64]`.
  Adds `CLT-PI-094` for overrides aimed at the system prompt ("disregard your system prompt"), which no existing rule matched even in plain text. It asks at the default sensitivity and denies only at paranoid.
  Not decoded: percent-encoding, ROT13, MIME-wrapped (multi-line) base64, UTF-16 base64, `0x41, 0x42` lists, homoglyphs and Unicode tag characters.

- Name every prompt-injection classifier hit uniquely in audit, telemetry and false-positive reports: `Text:OnlineClassifier [Misc]|<model version>-<text hash>|sgpi`. The model version is the first 8 hex characters of the SHA-256 over the model and tokenizer files; the text hash is the SHA-256 of the highest-risk chunk. Results below the 0.5 hit threshold keep the previous `sgml` name.

- Add submit-only threat rules. A rule with `flags: ["submit_only"]` never affects the verdict (no deny, ask or PostToolUse warning). When it matches on a non-deny verdict and Community IQ is enabled, Sage sends a non-blocking event to `/v2/heuristic`. Each rule may submit at most once per 24 hours per installation. The limit is tracked in `~/.sage/submit-limits.json`, and if that file can't be written, the event is dropped instead of being sent without a limit. Blocking `deny` telemetry is never capped. Adds the canary rules `DUMMY-CMD-SUBMIT-001` and `DUMMY-FILE-SUBMIT-001`.

### Patch Changes

- Add the Oh My Pi connector (`@gendigital/sage-omp`), an in-process hook that guards OMP `tool_call` events. It covers `bash`, `eval`, `debug` (launched programs, evaluate expressions, breakpoint conditions, custom DAP requests), `write`, `read` (local paths and URLs, with schemeless `www.` paths and collapsed `https:/` schemes canonicalized the way OMP's fetcher does), `edit` in every OMP edit mode (`hashline`, `replace`, `patch`, `apply_patch`, `sloppy`), and `ast_edit` (target paths plus replacement templates), so protection holds with hashline enabled or disabled. Edit patches are matched with OMP's own header leniency across all textual grammars, and the raw patch text is always scanned, so a payload whose headers sage cannot parse is still evaluated. Ships as a single CommonJS bundle (`dist/index.cjs`) — the same shape as the pi connector — because sage-core's ESM dist cannot load under Node's ESM loader. Ask verdicts prompt through `ctx.ui.confirm` and confirmed approvals persist for 10 minutes; without a UI (print mode, subagents) ask verdicts block. Core adds `"omp"` to `AgentRuntime`.

- Fix false positive in CLT-CRED-001 detection

- The session-start "Threat Detected" alert now ends with a short hint that false positives can be reported ("If this is a false positive, ask your agent to report it with the sage_report_false_positive MCP tool."). Runtime block messages (plus the matched rule id) and the prompt-injection warning use the same wording. The hint appears in both the verbose (CLI) and compact (IDE notification) layouts only when findings are listed; the clean "No threats found" message is unchanged.

## 0.14.0

### Minor Changes

- Allow users to report risky Skill Analyzer findings through the existing false-positive MCP flow. Skill verdict audit entries and the verdict cache now share analyzer job and report IDs, so current findings remain selectable if audit storage is unavailable or rotates. Reports reach `/v2/fp-report` as `SessionStart` / `Skill` events with normalized suspicious or malicious skill detection names and structured `skill_checks` metadata, while omitting empty `content` objects for compatibility with the Submit metadata roundtrip. Legacy cache entries receive stable UUIDs, malformed skill IDs are ignored, and list/report limits are enforced after candidate resolution. The tools select only the latest analyzed result per skill, preventing an older risky result from remaining reportable after the backend returns a corrected verdict, and omit analyzer summaries from globally scoped listings.

### Patch Changes

- Fix false "version not found" results for pnpm `catalog:` dependencies. In such case, package is ignored until extensive support is done.

## 0.13.0

### Minor Changes

- Add a `manage_status_line` setting for disabling Claude Code status-line management and its related startup hint.

- Add stable canonical names to Sage-owned detection signals and require explicit positive versions for heuristic rules.

- Show triggering rule IDs in detection notifications, false-positive guidance, and runtime audit entries, with tailored guidance for user-defined exception rules.

### Patch Changes

- Reduce false positives in five command and WMI heuristic rules by tightening command and token boundaries.

- Fix command and RC-file matching false positives, and add reusable regex macros for threat rules.

- Apply command-position matching across the threat corpus while preserving Windows `.exe` detection, improving quoted-text handling, and adding corpus-wide regression tests.

- Standardize shell detection with the shared `{{SHELLS}}` macro, including `ash`, `busybox`, `powershell`, and `pwsh`.

- Skip skills with no readable contents instead of repeatedly submitting them for analysis.

## 0.12.0

### Minor Changes

- Add skill verdict caching and async upload worker for security analysis

- scan personal skills and surface verdicts on the status line

- wire the skill-upload worker into the OpenCode connector so queued unknown skills are uploaded for analysis

- Send non-blocking prompt-injection near-miss hits as Community IQ telemetry to a separate heuristics endpoint (`/v2/heuristic`), gated on `community_iq`. PI risk thresholds are now fixed constants instead of `pi_check` config.

- Bump the model schema tag to `v2` so installs pick up the retrained prompt-injection classifier (`pi-model` 1.0.3). Clients on `v1` keep their existing model.

### Patch Changes

- Deploy versioned default configuration metadata to `~/.sage/config.defaults.json` so external tools can discover defaults while multiple installed Sage versions avoid overwriting newer defaults.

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

- Retry atomic JSON file renames on Windows when transient sharing violations briefly block replacement. This avoids fail-open cache and metadata write errors caused by antivirus, indexers, or sync clients holding short-lived file handles.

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

- Fix OpenCode approval flow: context.ask() returns Promise, not Effect — remove Effect.runPromise wrapper. Shorten actionId to 32 hex chars and echo original tool call in approval response.

- minor improvements to messaging and telemetry

- Use native OpenCode approval dialog for ask verdicts instead of LLM-mediated chat

## 0.9.0

### Minor Changes

- Bundle brand definitions internally and resolve via `config.brand_key`. Replaces `product_name`/`banner_text` with `name` (full) and `short_name` (for space-constrained notification bubbles).
- Migrate VS Code extension from Claude Code hooks to Copilot's native hook system. Add tool name canonicalization to core. Fix toolInput field normalization across all connectors so evaluator AMSI scanning and package-reputation checks work correctly for non-Claude-Code platforms.

  - **core**: Add `CanonicalToolType` vocabulary and `canonicalizeToolName()` helper

- Restrict ML pi_check to WebFetch pre-fetch with content-type filtering

  Move the ML prompt-injection classifier from a broad post-tool-use scan (all tools) to a targeted pre-tool-use pre-fetch on WebFetch only. Sage now fetches URL content itself, checks it against an extension allowlist and content-sniffing heuristics, then runs the PI classifier before the agent sees the page.

  - Add ContentFetchClient for HTTP pre-fetching with MIME filtering
  - Raise thresholds: high-risk 0.5→0.99 (deny), medium-risk 0.1→0.5 (warn)
  - Extension allowlist gates which URLs get scanned
  - Content sniffing fallback for extensionless URLs
  - Force-log audit entries when any signals fire, even on allow verdicts

- Improve PI detection UX and add relaxed-mode suppression

  - Separate raw snippets from score formatting in BundledPiProvider findings
  - Add richer PI reason strings with file basenames, scores, and content snippets
  - Suppress medium-risk PI signals under sensitivity=relaxed (engine, evaluator, PostToolUse connectors)

- Add skill analyzer: content-addressable skill ID computation and skill-check API client for detecting risky skill packages during plugin scanning
- Add ML-based prompt injection detection (heuristic rules + ONNX model)
- improve audit log and telemetry to produce accurate data for verdict tracking and reporting issues

### Patch Changes

- 13c21ce: Add session-start plugin scanning to VS Code/Cursor extension, aligning with Claude Code, OpenClaw, and OpenCode connectors. Scan co-installed extensions for threat patterns at IDE activation and surface findings via native notifications.
- fd96942: fix pi-deps-installer treating partial/broken onnxruntime-node directories as valid installs

## 0.8.0

### Minor Changes

- Add white-label branding support. Product name, banner text, and extension command palette entries are configurable per installation via ~/.sage/branding.json.
- new community iq feature to improve detection capabilities

### Patch Changes

- fix: package check will no longer incorrectly handle shortened or composite version specification for npm packages; PyPI package check is now also more robust and only validates version for exact version specification

## 0.7.0

### Minor Changes

- new feature: exceptions - finer grained control over block/allow (replacing old allowlist which is now read only)
- Add per-session detection notifications: statusline file tracking in core, auto-configured Claude Code status line, IDE notifications in Cursor/VS Code extension, and TUI toasts in OpenCode. Fix OpenClaw E2E model default to match gateway API change.

### Patch Changes

- Fix OpenClaw security check FPs
- Fix marketplace migration check for new `known_marketplaces.json` object format (previously assumed array)
- add shared MCP server package with false positive reporting and audit log tools

## 0.6.0

### Minor Changes

- Add 17 new threat rules: copy/move evasion detection (CLT-CRED-007/008, CLT-WIN-CRED-010), deletion protection for .env, database, and .git (CLT-CMD-027/028/029), and file path rules for Android signing, Firebase, cloud creds, package manager tokens, Terraform state, vault/secrets, private keys/certs, kubeconfig, build system creds, shell history, and JetBrains DB creds (CLT-FILE-010..020).
- Extract command artifacts from JS/TS plugin files using regex-based detection of Node.js/Bun/zx command execution APIs. Add .mjs/.mts to scannable extensions.
- Rename packages from `@sage/*` to `@gendigital/sage-*`, update GitHub org from `avast/sage` to `gendigitalinc/sage`, and add a one-time migration banner for Claude Code users still referencing the old marketplace URL.

### Patch Changes

- Bypass OpenClaw security check false positives on Sage installation.
- Move @gendigital/sage-core from dependencies to devDependencies in claude-code and extension packages (core is bundled by esbuild, not needed at runtime). Add prepack guard to core, openclaw, and opencode to reject publish with unresolved workspace: references when not using pnpm.
- Stale entries in cache get ignored (and removed)

## 0.5.2

### Patch Changes

- Fix the version check URL and the changeset configuration for OpenClaw and OpenCode.

## 0.5.1

### Patch Changes

- Fixed cursor hooks not working in some cases.

## 0.5.0

### Minor Changes

- Intercept Read and Delete tools for security checks
- Add `extractFromRead` and `extractFromDelete` to core extractors
- Anti-malware Scan Interface (AMSI) integration on Windows
- 64 macOS-specific threat rules
- Unify approval store, guard orchestrator, and allowlist tool logic into core

### Patch Changes

- Guard fnUninitialize call during AMSI session open failure cleanup
- Fix CLT-CMD-006 false positives on `rm -rf /absolute/path` and add CLT-CMD-026 for critical system directory protection.
- Extend version check to allow for finer-grained version checking based on individual packages.
- Hardened config path resolution to prevent config directory escapes.
- Add FN/FP test coverage for threat detection rules; tighten CLT-CRED-003 to exclude .env.example, .env.sample, .env.template, and .env.dist writes (including compound forms like .env.local.example) while adding .prod, .stage, .dev, .test suffix coverage; align CLT-FILE-008 with path-segment boundary to avoid matching non-dotfile paths; exclude template suffixes from CLT-CRED-004 reads
