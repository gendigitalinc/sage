# @gendigital/sage-mcp

## 0.16.0

### Minor Changes

- Make session-start plugin-scan findings reportable as false positives. `sage_list_audit_entries` and `sage_report_false_positive` now expose `plugin_scan` audit entries as per-finding reportable entries: each finding gets its own entry_id (with a deterministic fallback id for pre-upgrade entries), canonical `url_checks`/`file_checks`/`amsi_checks` signals, dedup per (plugin, threat, artifact) keeping the newest, and reports mapped onto `hook_type: "SessionStart"`, `tool_type: "Plugin"`. Plugin findings are global and reported only via explicit entry_ids, mirroring skill verdicts. The scanner also persists the reporting detection names (URL reputation, file reputation, AMSI label) and the raw AMSI result on findings — previously the banner showed them but the audit log discarded them — and URL-check findings now keep the full untruncated URL as their artifact.

### Patch Changes

- Updated dependencies:
  - Updated dependency `@gendigital/sage-core` to `0.16.0`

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

- Updated dependencies:
  - Updated dependency `@gendigital/sage-core` to `0.15.0`

## 0.14.0

### Minor Changes

- Allow users to report risky Skill Analyzer findings through the existing false-positive MCP flow. Skill verdict audit entries and the verdict cache now share analyzer job and report IDs, so current findings remain selectable if audit storage is unavailable or rotates. Reports reach `/v2/fp-report` as `SessionStart` / `Skill` events with normalized suspicious or malicious skill detection names and structured `skill_checks` metadata, while omitting empty `content` objects for compatibility with the Submit metadata roundtrip. Legacy cache entries receive stable UUIDs, malformed skill IDs are ignored, and list/report limits are enforced after candidate resolution. The tools select only the latest analyzed result per skill, preventing an older risky result from remaining reportable after the backend returns a corrected verdict, and omit analyzer summaries from globally scoped listings.

### Patch Changes

- Updated dependencies:
  - Updated dependency `@gendigital/sage-core` to `0.14.0`

## 0.13.0

### Patch Changes

- Add stable canonical names to Sage-owned detection signals and require explicit positive versions for heuristic rules.

- Updated dependencies:
  - Updated dependency `@gendigital/sage-core` to `0.13.0`

## 0.12.0

### Patch Changes

- Updated dependencies:
  - Updated dependency `@gendigital/sage-core` to `0.12.0`

## 0.11.0

### Minor Changes

- Add 13 threat rules from [ATR (Agent Threat Rules)](https://github.com/Agent-Threat-Rule/agent-threat-rules) under MIT (ATR project). In `prompt-injection.yaml`: 4 rules (CLT-PI-052 MCP IMPORTANT-tag shadowing, CLT-PI-091 HTML-comment delivery, CLT-PI-092 jailbreak persona, CLT-PI-093 CJK pivot). In `agent-layer.yaml`: 9 rules covering MCP path traversal (CLT-MCP-004), skill-package compromise (CLT-SKL-001/002/004/005/006/008: mandatory override, base64 payload, hidden comment exfil, Unicode Tag smuggling, compound archival exfil, auto-approve rider), PEM key leak (CLT-CTX-003), and MCP filesystem typosquatting (CLT-SUPPLY-002). All rules match `content` artifacts (Write/Edit content and plugin/skill file scans).

### Patch Changes

- Updated dependencies:
  - Updated dependency `@gendigital/sage-core` to `0.11.0`

## 0.10.0

### Minor Changes

- Add configurable operational JSONL logging for Sage runtimes. Emit structured diagnostics from core evaluation, telemetry, hooks, MCP servers, and connector startup paths into `~/.sage/operational.jsonl`, with level filtering and rotation alongside the existing audit log behavior.

### Patch Changes

- Updated dependencies:
  - Updated dependency `@gendigital/sage-core` to `0.10.0`

## 0.9.0

### Minor Changes

- Bundle brand definitions internally and resolve via `config.brand_key`. Replaces `product_name`/`banner_text` with `name` (full) and `short_name` (for space-constrained notification bubbles).
- improve audit log and telemetry to produce accurate data for verdict tracking and reporting issues

### Patch Changes

- Updated dependencies
  - @gendigital/sage-core@0.9.0

## 0.8.0

### Minor Changes

- Add white-label branding support. Product name, banner text, and extension command palette entries are configurable per installation via ~/.sage/branding.json.

### Patch Changes

- Updated dependencies
  - @gendigital/sage-core@0.8.0

## 0.7.0

### Minor Changes

- Align version with core and other packages

### Patch Changes

- Updated dependencies [6e5d727]
- Updated dependencies [dd59f18]
- Updated dependencies [a3d7167]
- Updated dependencies [693ac93]
- Updated dependencies [069166d]
  - @gendigital/sage-core@0.7.0
