import { createHash, randomUUID } from "node:crypto";
import {
	amsiDetectionName,
	amsiReportingData,
	type Branding,
	buildSageProxyEnvelope,
	buildSkillCheckSignal,
	defaultBranding,
	formatReportingDetectionName,
	getInstallationId,
	getRecentEntries,
	type HookType,
	hasReportableDetectionSignals,
	isFreshTimestamp,
	isSkillId,
	type Logger,
	loadConfig,
	loadExtendedInfo,
	loadSkillVerdictCacheReadOnly,
	mergeExtendedInfo,
	readProductJsonVersion,
	resolveEndpoint,
	resolveSkillVerdictEntryId,
	scrubHomePath,
	skillCacheTtlMs,
} from "@gendigital/sage-core";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { textResult } from "./utils.js";

type AuditRuntimeVerdictEntry = {
	type?: unknown;
	entry_id?: unknown;
	timestamp?: unknown;
	session_id?: unknown;
	conversation_id?: unknown;
	agent_runtime?: unknown;
	tool_name?: unknown;
	tool_input_summary?: unknown;
	artifacts?: unknown;
	verdict?: unknown;
	severity?: unknown;
	reasons?: unknown;
	source?: unknown;
	custom_threat_matched?: unknown;
	non_custom_detection_matched?: unknown;
	user_override?: unknown;
	signals?: unknown;
	content?: unknown;
	content_snippet?: unknown;
	hook_type?: unknown;
};

type AuditSkillVerdictEntry = {
	type?: unknown;
	entry_id?: unknown;
	timestamp?: unknown;
	agent_runtime?: unknown;
	skill_id?: unknown;
	job_id?: unknown;
	status?: unknown;
	verdict?: unknown;
	summary?: unknown;
	signals?: unknown;
};

type AuditPluginScanEntry = {
	type?: unknown;
	timestamp?: unknown;
	agent_runtime?: unknown;
	plugin_key?: unknown;
	plugin_version?: unknown;
	findings?: unknown;
};

type AuditPluginScanFinding = {
	entry_id?: unknown;
	threat_id?: unknown;
	title?: unknown;
	severity?: unknown;
	artifact?: unknown;
	source_file?: unknown;
	detection_names?: unknown;
	amsi_result?: unknown;
};

/** A reportable plugin_scan finding, flattened out of its parent audit entry. */
type PluginScanFindingEntry = {
	type: "plugin_scan";
	entry_id: string;
	timestamp?: unknown;
	agent_runtime?: unknown;
	plugin_key: string;
	plugin_version?: unknown;
	threat_id: string;
	artifact: string;
	severity?: unknown;
	source_file?: unknown;
	signals: Record<string, unknown>;
};

function asString(v: unknown): string | undefined {
	return typeof v === "string" ? v : undefined;
}

/**
 * Resolve the host agent runtime version once at module load.
 *
 * The MCP server runs as a child process spawned by the IDE; it has no access
 * to `vscode.version` or `vscode.env.appRoot`. Instead the extension injects
 * the application root via the `SAGE_APP_ROOT` env var (see
 * `mcp_config_installer.ts`), and we read `product.json` from there. This
 * matches the resolution strategy used by the hook runner (`sage-hook.ts`),
 * so heartbeats, detection telemetry, and FP reports all converge on the
 * same value for a given host install.
 *
 * `readProductJsonVersion` is fail-open and returns the string `"unknown"`
 * when `product.json` is missing, unreadable, malformed, or lacks a `version`
 * field. We collapse that sentinel into `undefined` here so the downstream
 * `?? process.env.SAGE_AGENT_RUNTIME_VERSION ?? "unknown"` cascade can fall
 * through to the env-var override; otherwise a stale or stripped `appRoot`
 * would pin every FP report's `agent_runtime_version` to `"unknown"` and
 * silently break runtime-version correlation in the backend.
 *
 * Resolved once because the value cannot change without a host restart, and
 * a host restart re-spawns the MCP server.
 */
const HOST_AGENT_RUNTIME_VERSION = (() => {
	const appRoot = process.env.SAGE_APP_ROOT;
	if (!appRoot) return undefined;
	const resolved = readProductJsonVersion(appRoot);
	return resolved === "unknown" ? undefined : resolved;
})();

/**
 * Read the structured `content` snapshot stored in a runtime_verdict audit
 * entry. The snapshot is produced by `buildContentSnapshot` in core (caps,
 * home-path scrubbing, deterministic multi-value selection all applied
 * upstream) and persisted verbatim by `logVerdict`. The FP tool reads it
 * directly with no reconstruction. Legacy entries without a `content` field
 * produce an empty object here, which payload construction omits entirely.
 */
function readContent(entry: AuditRuntimeVerdictEntry): Record<string, unknown> {
	const raw = entry.content;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	return raw as Record<string, unknown>;
}

function readContentSnippet(entry: AuditRuntimeVerdictEntry): string | undefined {
	return asString(entry.content_snippet);
}

function isRuntimeVerdictEntry(v: unknown): v is AuditRuntimeVerdictEntry {
	if (!v || typeof v !== "object" || Array.isArray(v)) return false;
	const entry = v as Record<string, unknown>;
	return (
		entry.type === "runtime_verdict" &&
		(entry.custom_threat_matched !== true ||
			entry.non_custom_detection_matched === true ||
			hasReportableDetectionSignals(parseRuntimeAuditSignals(entry.signals)))
	);
}

/** A skill_verdict entry whose `skill_id` the guards below have already validated. */
type AnalyzedSkillVerdictEntry = AuditSkillVerdictEntry & { skill_id: string };

function isAnalyzedSkillVerdictEntry(v: unknown): v is AnalyzedSkillVerdictEntry {
	if (!v || typeof v !== "object" || Array.isArray(v)) return false;
	const entry = v as Record<string, unknown>;
	return (
		entry.type === "skill_verdict" &&
		entry.status === "analyzed" &&
		isSkillId(asString(entry.skill_id) ?? "")
	);
}

function isReportableSkillVerdictEntry(v: unknown): v is AnalyzedSkillVerdictEntry {
	if (!isAnalyzedSkillVerdictEntry(v)) return false;
	const entry = v as Record<string, unknown>;
	const verdict = asString(entry.verdict)?.toUpperCase();
	return (verdict === "HIGH" || verdict === "CRITICAL") && asString(entry.entry_id) !== undefined;
}

/**
 * Return at most one current reportable analyzer result per skill. Generation
 * timestamps reconcile audit and cache candidates; append order breaks ties.
 *
 * Deduplication deliberately happens before the risk filter. A newer SAFE
 * result (or a malformed/legacy analyzed result without an entry_id) therefore
 * suppresses an older HIGH/CRITICAL entry instead of exposing stale data.
 */
function latestReportableSkillVerdicts(
	entries: unknown[],
	ttlMs: number,
	now = Date.now(),
): AuditSkillVerdictEntry[] {
	const latestBySkillId = new Map<string, { entry: AuditSkillVerdictEntry; timestamp: number }>();
	for (const entry of entries) {
		if (!isAnalyzedSkillVerdictEntry(entry)) continue;
		const timestamp = Date.parse(asString(entry.timestamp) ?? "");
		if (!isFreshTimestamp(timestamp, ttlMs, now)) continue;
		const normalizedSkillId = entry.skill_id.toLowerCase();
		const current = latestBySkillId.get(normalizedSkillId);
		if (current && timestamp < current.timestamp) continue;
		latestBySkillId.delete(normalizedSkillId);
		latestBySkillId.set(normalizedSkillId, { entry, timestamp });
	}
	return [...latestBySkillId.values()]
		.map(({ entry }) => entry)
		.filter(isReportableSkillVerdictEntry);
}

/**
 * Adapter: presents verdict-cache rows in the audit-entry shape so both stores
 * can go through one merge and one reporting path. Nothing here is read back
 * from the audit log — `signals` is rebuilt from the cached verdict, and
 * entries written before `entryId` was persisted get a derived one.
 */
async function cachedSkillVerdictEntries(
	config: Awaited<ReturnType<typeof loadConfig>>,
	logger: Logger,
): Promise<AuditSkillVerdictEntry[]> {
	const cache = await loadSkillVerdictCacheReadOnly(undefined, skillCacheTtlMs(config), logger);
	return Object.entries(cache.entries).flatMap(([skillId, entry]) => {
		if (!isSkillId(skillId)) return [];
		// Verdict-less rows are the sentinel the upload worker caches for skills it
		// can never analyze (too large / empty). The audit log records those under a
		// non-`analyzed` status, so skipping them keeps both stores consistent
		// instead of letting a sentinel win the newest-generation comparison.
		if (!entry.verdict) return [];
		const normalizedSkillId = skillId.toLowerCase();
		const analyzerVerdict = entry.verdict.toUpperCase();
		const signal = buildSkillCheckSignal(normalizedSkillId, analyzerVerdict, entry.jobId);
		return [
			{
				type: "skill_verdict",
				entry_id: resolveSkillVerdictEntryId(normalizedSkillId, entry),
				timestamp: entry.analyzedAt,
				agent_runtime: entry.sources?.[0]?.agentRuntime,
				skill_id: normalizedSkillId,
				job_id: entry.jobId,
				status: "analyzed",
				verdict: analyzerVerdict,
				signals: signal ? { skill_checks: [signal] } : undefined,
			},
		];
	});
}

function getConversationId(entry: AuditRuntimeVerdictEntry): string | undefined {
	return asString(entry.conversation_id) ?? asString(entry.session_id);
}

/**
 * Rebuild the canonical FP signal for a stored plugin-scan finding.
 *
 * New findings carry `detection_names` (pipe-separated names from the URL
 * reputation service, file reputation names, or the derived AMSI label — the
 * backend FP-report lookup key).
 * Findings logged before that field existed fall back to the threat id as the
 * detection name: degraded, but still enough to file a report; the free-text
 * comment carries the rest.
 *
 * SKILL_CHECK findings are excluded — they are reported through the
 * authoritative skill_verdict path, which dedupes by skill id. EXCEPTION-DENY
 * findings come from the user's own exception config, so neither is a
 * detection the backend could resolve as a false positive.
 */
function pluginFindingSignals(
	finding: AuditPluginScanFinding,
	pluginKey: string,
): Record<string, unknown> | undefined {
	const threatId = asString(finding.threat_id) ?? "";
	const artifact = asString(finding.artifact);
	if (!artifact) return undefined;
	const detectionNames = Array.isArray(finding.detection_names)
		? finding.detection_names.filter(
				(name): name is string => typeof name === "string" && name.length > 0,
			)
		: [];
	if (threatId === "URL_CHECK") {
		const names = detectionNames.length > 0 ? detectionNames : ["URL_CHECK"];
		return { url_checks: names.map((name) => ({ detection_name: name, url: artifact })) };
	}
	if (threatId === "FILE_CHECK") {
		const names = detectionNames.length > 0 ? detectionNames : ["FILE_CHECK"];
		return { file_checks: names.map((name) => ({ detection_name: name, file_sha256: artifact })) };
	}
	if (threatId === "AMSI_SCAN") {
		const contentName = asString(finding.source_file);
		if (!contentName) return undefined;
		// Pre-upgrade findings carry neither detection_names nor amsi_result, but
		// their title ("AMSI detection (result=32768)") still holds the numeric
		// result, from which the canonical reporting name is rebuilt.
		const amsiResult =
			typeof finding.amsi_result === "number"
				? Math.trunc(finding.amsi_result)
				: parseLegacyAmsiResult(asString(finding.title));
		if (amsiResult === undefined) return undefined;
		const detectionName =
			detectionNames[0] ??
			formatReportingDetectionName(
				amsiDetectionName(amsiResult),
				"amsi",
				amsiReportingData(amsiResult),
			);
		return {
			amsi_checks: [
				{
					detection_name: detectionName,
					// Plugin-qualified scan target, matching what the scanner passed to
					// the AMSI engine.
					content_name: `${pluginKey}/${contentName}`,
					amsi_result: amsiResult,
					// The stored artifact is the scanner's capped content snippet — the
					// only sample evidence an AMSI report carries (the synthesized name
					// alone cannot identify the scanned content).
					// Home-path scrubbed like runtime AMSI signals (buildAmsiSignal): plugin
					// file content may embed absolute paths, and the backend must never
					// receive the user's home directory.
					...(artifact ? { content_snippet: scrubHomePath(artifact) } : {}),
				},
			],
		};
	}
	// Unmatched threat types are deliberately not FP-reportable as plugin
	// findings: SKILL_CHECK findings go through the authoritative skill_verdict
	// path (which dedupes by skill id), and EXCEPTION-DENY findings originate
	// from the user's own exception config — neither is a backend detection
	// that an FP report could resolve.
	return undefined;
}

/**
 * Extract the numeric AMSI result from a legacy finding title
 * ("AMSI detection (result=32768)"). Pre-upgrade findings stored it nowhere
 * else, yet it is all that is needed to rebuild the canonical signal.
 */
function parseLegacyAmsiResult(title: string | undefined): number | undefined {
	const match = /result=(\d+)/.exec(title ?? "");
	if (!match) return undefined;
	const parsed = Number.parseInt(match[1] ?? "", 10);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

/**
 * Identity of a plugin-scan finding, used for deduplication and for the
 * deterministic fallback entry_id of pre-upgrade findings.
 *
 * AMSI artifacts are capped content snippets, not identities: two different
 * files can share a prefix (e.g. the same license header), so the source file
 * disambiguates them. All other threat types identify by artifact alone.
 */
function pluginFindingIdentityKey(finding: {
	plugin_key: string;
	threat_id: string;
	artifact: string;
	source_file?: unknown;
}): string {
	const base = `${finding.plugin_key}|${finding.threat_id}|${finding.artifact}`;
	if (finding.threat_id !== "AMSI_SCAN") return base;
	return `${base}|${asString(finding.source_file) ?? ""}`;
}

/**
 * Flatten every `plugin_scan` audit entry into per-finding reportable
 * entries, in append order, without deduplicating.
 *
 * Findings written before per-finding entry_ids existed get a deterministic
 * fallback id derived from the finding's identity key (see
 * {@link pluginFindingIdentityKey}) — the same pattern as pre-upgrade skill
 * cache rows — so historical incidents stay reportable.
 */
function flattenPluginScanFindings(entries: unknown[]): PluginScanFindingEntry[] {
	const flattened: PluginScanFindingEntry[] = [];
	for (const raw of entries) {
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
		const entry = raw as AuditPluginScanEntry;
		if (entry.type !== "plugin_scan") continue;
		const pluginKey = asString(entry.plugin_key);
		if (!pluginKey) continue;
		const findings = Array.isArray(entry.findings) ? entry.findings : [];
		for (const rawFinding of findings) {
			if (!rawFinding || typeof rawFinding !== "object" || Array.isArray(rawFinding)) continue;
			const finding = rawFinding as AuditPluginScanFinding;
			const signals = pluginFindingSignals(finding, pluginKey);
			if (!signals) continue;
			const threatId = asString(finding.threat_id) ?? "";
			const artifact = asString(finding.artifact) ?? "";
			const identityKey = pluginFindingIdentityKey({
				plugin_key: pluginKey,
				threat_id: threatId,
				artifact,
				source_file: finding.source_file,
			});
			flattened.push({
				type: "plugin_scan",
				entry_id:
					asString(finding.entry_id) ?? createHash("sha256").update(identityKey).digest("hex"),
				timestamp: entry.timestamp,
				agent_runtime: entry.agent_runtime,
				plugin_key: pluginKey,
				plugin_version: entry.plugin_version,
				threat_id: threatId,
				artifact,
				severity: finding.severity,
				source_file: finding.source_file,
				signals,
			});
		}
	}
	return flattened;
}

/**
 * Keep only the newest flattened finding per finding identity, for listing.
 *
 * Session-start scan results are re-logged every session while the finding
 * stays cached, so one long-standing detection can appear dozens of times;
 * deduping keeps the list proportional to the actual distinct detections.
 * Later append order breaks timestamp ties (getRecentEntries appends), so a
 * re-log with an identical timestamp still supersedes the older occurrence —
 * matching the skill-verdict merge. Explicitly reported entry_ids are
 * resolved against the full flattened list, not this deduped view, so an id
 * listed in an earlier session stays reportable after a re-log mints a newer
 * id for the same finding.
 */
function dedupePluginScanFindings(findings: PluginScanFindingEntry[]): PluginScanFindingEntry[] {
	const latest = new Map<string, PluginScanFindingEntry>();
	for (const finding of findings) {
		const key = pluginFindingIdentityKey(finding);
		const current = latest.get(key);
		// Strict `>`: equal (or missing) timestamps fall through to the later
		// appended finding, which is the newer occurrence.
		if (current && getEntryTimestamp(current) > getEntryTimestamp(finding)) continue;
		latest.set(key, finding);
	}
	return [...latest.values()];
}

/**
 * Keep only the newest flattened finding per resolved entry_id, for explicit
 * entry_id selection.
 *
 * Legacy findings share one deterministic fallback id across every logged
 * occurrence, so resolving an explicit id against the raw flattened history
 * would match — and submit — every occurrence as a separate duplicate report
 * with the same event_id. Newer persisted UUIDs are unique by construction and
 * pass through unchanged, so a stale id from an earlier session still
 * resolves to its single occurrence. Later append order breaks timestamp ties.
 */
function dedupePluginFindingsById(findings: PluginScanFindingEntry[]): PluginScanFindingEntry[] {
	const latest = new Map<string, PluginScanFindingEntry>();
	for (const finding of findings) {
		const current = latest.get(finding.entry_id);
		// Strict `>`: equal (or missing) timestamps fall through to the later
		// appended finding, which is the newer occurrence.
		if (current && getEntryTimestamp(current) > getEntryTimestamp(finding)) continue;
		latest.set(finding.entry_id, finding);
	}
	return [...latest.values()];
}

function getEntryId(
	entry: AuditRuntimeVerdictEntry | AuditSkillVerdictEntry | PluginScanFindingEntry,
): string | undefined {
	return asString(entry.entry_id);
}

function getEntryTimestamp(
	entry: AuditRuntimeVerdictEntry | AuditSkillVerdictEntry | PluginScanFindingEntry,
): number {
	const timestamp = Date.parse(asString(entry.timestamp) ?? "");
	return Number.isFinite(timestamp) ? timestamp : 0;
}

function asHookType(value: unknown): HookType | undefined {
	const s = asString(value);
	if (
		s === "PreToolUse" ||
		s === "PostToolUse" ||
		s === "SessionStart" ||
		s === "GatewayStart" ||
		s === "BeforeAgentStart" ||
		s === "MessagesTransform"
	) {
		return s;
	}
	return undefined;
}

/**
 * Derived deny/ask for entries that carry no verdict of their own: skill
 * analyzer verdicts (HIGH/CRITICAL) and plugin-scan finding severities.
 * CRITICAL maps to deny, everything else to ask — the mapping the shipped
 * skill-verdict flow established.
 */
function derivedNonRuntimeVerdict(value: string): "deny" | "ask" {
	return value.trim().toUpperCase() === "CRITICAL" ? "deny" : "ask";
}

/**
 * Type-specific report mapping for one selected audit entry.
 *
 * Runtime verdicts carry their own verdict, hook_type, and possible user
 * override; skill and plugin-scan entries are SessionStart findings whose
 * deny/ask verdict is derived. `runtimeEntry` is set only for runtime
 * entries — the only kind carrying a content snapshot or user_override.
 */
type ReportEntryShape = {
	runtimeEntry?: AuditRuntimeVerdictEntry;
	toolType: string;
	verdict: string;
	userAction: "allowed" | "blocked";
	hookType: HookType;
};

function reportEntryShape(
	e: AuditRuntimeVerdictEntry | AuditSkillVerdictEntry | PluginScanFindingEntry,
): ReportEntryShape {
	if (isReportableSkillVerdictEntry(e)) {
		return {
			toolType: "Skill",
			verdict: derivedNonRuntimeVerdict(asString(e.verdict) ?? ""),
			userAction: "blocked",
			hookType: "SessionStart",
		};
	}
	if (e.type === "plugin_scan") {
		const pluginScan = e as PluginScanFindingEntry;
		return {
			toolType: "Plugin",
			// Session-start findings never block — they surface as a warning banner —
			// so the derived verdict mirrors the skill mapping for uniform
			// deny/ask handling downstream.
			verdict: derivedNonRuntimeVerdict(asString(pluginScan.severity) ?? ""),
			userAction: "blocked",
			hookType: "SessionStart",
		};
	}
	const runtimeEntry = e as AuditRuntimeVerdictEntry;
	const verdict = asString(runtimeEntry.verdict) ?? "deny";
	return {
		runtimeEntry,
		toolType: asString(runtimeEntry.tool_name) ?? "Unknown",
		verdict,
		userAction: verdict === "allow" || runtimeEntry.user_override === true ? "allowed" : "blocked",
		hookType: asHookType(runtimeEntry.hook_type) ?? "PreToolUse",
	};
}

async function postMultipart(
	endpoint: string,
	payload: unknown,
	timeoutSeconds: number,
): Promise<{ ok: boolean; status: number; bodyText: string }> {
	const timeoutMs = Math.max(1, Math.floor(timeoutSeconds * 1000));
	const form = new FormData();
	form.append("type", "fp");
	form.append("metadata", JSON.stringify(payload));
	const res = await fetch(endpoint, {
		method: "POST",
		body: form,
		signal: AbortSignal.timeout(timeoutMs),
	});
	const bodyText = await res.text().catch(() => "");
	return { ok: res.ok, status: res.status, bodyText };
}

const MAX_AUDIT_SCAN_ENTRIES = 5000;

const ListInputSchema = z.object({
	conversation_id: z
		.string()
		.optional()
		.describe("Conversation id to filter audit entries; if omitted, uses the most recent one."),
	limit: z
		.number()
		.int()
		.min(1)
		.max(MAX_AUDIT_SCAN_ENTRIES)
		.optional()
		.describe("Max merged entries to return."),
});

const MAX_IMPLICIT_ENTRIES = 3;
const MAX_EXPLICIT_ENTRIES = 10;

const ReportInputSchema = z.object({
	conversation_id: z
		.string()
		.optional()
		.describe("Conversation id to filter audit entries; if omitted, uses the most recent one."),
	description: z.string().min(1).describe("Short description of what is a false positive."),
	reasoning: z
		.string()
		.min(1)
		.describe("Reasoning for why this should be treated as a false positive."),
	agent_runtime_version: z
		.string()
		.optional()
		.describe(
			"Optional agent runtime version override (Cursor/VS Code/Claude version). If omitted, the server resolves the host version from SAGE_APP_ROOT (the application root injected by the Sage extension at MCP-server install time, used to read product.json), then falls back to SAGE_AGENT_RUNTIME_VERSION env, then 'unknown'.",
		),
	entry_ids: z
		.array(z.string())
		.max(MAX_EXPLICIT_ENTRIES)
		.optional()
		.describe(
			`REQUIRED in normal use: list of specific audit entry_ids to report as false positives. ALWAYS call sage_list_audit_entries first to inspect the audit log and identify the exact deny/ask verdict the user considers a false positive, then pass its entry_id here. Up to ${MAX_EXPLICIT_ENTRIES} entry_ids may be provided per call. Omitting this parameter is a fallback that submits up to ${MAX_IMPLICIT_ENTRIES} most recent deny/ask entries for the conversation, which may include irrelevant verdicts and should only be used when entry_id discovery is impossible.`,
		),
	dry_run: z.boolean().optional().describe("If true, do not POST; just show the payload."),
});

/**
 * Parse the runtime detection signals off a stored entry.
 *
 * `skill_checks` is absent by design, not by oversight: a skill signal is
 * rebuilt from the authoritative verdict at the call sites, so parsing the
 * stored one here would put unvalidated text back into the report. The name
 * says "runtime" to keep that boundary visible.
 */
function parseRuntimeAuditSignals(
	raw: unknown,
	options: { includePiContentSnippet?: boolean; includeAmsiContentSnippet?: boolean } = {},
): {
	heuristics?: { detection_name?: string; rule_id: string; rule_version?: number }[];
	url_checks?: { detection_name: string; url: string }[];
	file_checks?: { detection_name: string; file_sha256: string }[];
	package_checks?: {
		detection_name: string;
		package_name: string;
		package_version?: string;
		package_registry: string;
	}[];
	pi_checks?: {
		detection_name?: string;
		risk: number;
		model_id: string;
		content_name: string;
		content_snippet?: string;
	}[];
	amsi_checks?: {
		detection_name: string;
		content_name: string;
		content_snippet?: string;
		amsi_result: number;
	}[];
} {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const includePiContentSnippet = options.includePiContentSnippet ?? true;
	// AMSI snippets are untrusted scanned content — same redaction treatment as PI
	// snippets for model-visible responses (listing, dry-run).
	const includeAmsiContentSnippet = options.includeAmsiContentSnippet ?? true;
	const obj = raw as Record<string, unknown>;

	const heuristicsRaw = obj.heuristics;
	const urlChecksRaw = obj.url_checks;
	const fileChecksRaw = obj.file_checks;
	const packageChecksRaw = obj.package_checks;
	const piChecksRaw = obj.pi_checks;
	const amsiChecksRaw = obj.amsi_checks;

	const heuristics = Array.isArray(heuristicsRaw)
		? heuristicsRaw
				.map((h) => {
					if (!h || typeof h !== "object" || Array.isArray(h)) return null;
					const rec = h as Record<string, unknown>;
					const detection_name = asString(rec.detection_name);
					const rule_id = asString(rec.rule_id);
					const rule_version =
						typeof rec.rule_version === "number" ? Math.trunc(rec.rule_version) : undefined;
					if (!rule_id) return null;
					return {
						...(detection_name ? { detection_name } : {}),
						rule_id,
						rule_version,
					};
				})
				.filter(Boolean)
		: undefined;

	const url_checks = Array.isArray(urlChecksRaw)
		? urlChecksRaw
				.map((u) => {
					if (!u || typeof u !== "object" || Array.isArray(u)) return null;
					const rec = u as Record<string, unknown>;
					const detection_name = asString(rec.detection_name);
					const url = asString(rec.url);
					if (!detection_name || !url) return null;
					return { detection_name, url };
				})
				.filter(Boolean)
		: undefined;

	const file_checks = Array.isArray(fileChecksRaw)
		? fileChecksRaw
				.map((f) => {
					if (!f || typeof f !== "object" || Array.isArray(f)) return null;
					const rec = f as Record<string, unknown>;
					const detection_name = asString(rec.detection_name);
					const file_sha256 = asString(rec.file_sha256);
					if (!detection_name || !file_sha256) return null;
					return { detection_name, file_sha256 };
				})
				.filter(Boolean)
		: undefined;

	const package_checks = Array.isArray(packageChecksRaw)
		? packageChecksRaw
				.map((p) => {
					if (!p || typeof p !== "object" || Array.isArray(p)) return null;
					const rec = p as Record<string, unknown>;
					const detection_name = asString(rec.detection_name);
					const package_name = asString(rec.package_name);
					const package_version = asString(rec.package_version);
					const package_registry = asString(rec.package_registry);
					if (!detection_name || !package_name || !package_registry) return null;
					return { detection_name, package_name, package_version, package_registry };
				})
				.filter(Boolean)
		: undefined;

	const pi_checks = Array.isArray(piChecksRaw)
		? piChecksRaw
				.map((m) => {
					if (!m || typeof m !== "object" || Array.isArray(m)) return null;
					const rec = m as Record<string, unknown>;
					const detection_name = asString(rec.detection_name);
					const risk = typeof rec.risk === "number" ? rec.risk : undefined;
					const model_id = asString(rec.model_id);
					const content_name = asString(rec.content_name);
					const content_snippet = asString(rec.content_snippet);
					if (risk === undefined || !model_id || !content_name) return null;
					return {
						...(detection_name ? { detection_name } : {}),
						risk,
						model_id,
						content_name,
						...(content_snippet && includePiContentSnippet ? { content_snippet } : {}),
					};
				})
				.filter(Boolean)
		: undefined;

	// AMSI signals carry a reporting `detection_name` (the Win32 AMSI API only
	// returns a numeric threat level, so `evaluator.ts:buildAmsiSignal` derives
	// the canonical label and appends `sgam:<AMSI rule name>:<hex result>|sage`).
	// Forwarding this entry preserves the full name in the FP payload so the
	// backend can triage AMSI-driven denies; otherwise the only AMSI evidence
	// available downstream would be the free-text reasons string.
	const amsi_checks = Array.isArray(amsiChecksRaw)
		? amsiChecksRaw
				.map((a) => {
					if (!a || typeof a !== "object" || Array.isArray(a)) return null;
					const rec = a as Record<string, unknown>;
					const detection_name = asString(rec.detection_name);
					const content_name = asString(rec.content_name);
					const content_snippet = asString(rec.content_snippet);
					const amsi_result =
						typeof rec.amsi_result === "number" ? Math.trunc(rec.amsi_result) : undefined;
					if (!detection_name || !content_name || amsi_result === undefined) return null;
					return {
						detection_name,
						content_name,
						amsi_result,
						...(content_snippet && includeAmsiContentSnippet ? { content_snippet } : {}),
					};
				})
				.filter(Boolean)
		: undefined;

	return {
		heuristics:
			heuristics && heuristics.length > 0
				? (heuristics as {
						detection_name?: string;
						rule_id: string;
						rule_version?: number;
					}[])
				: undefined,
		url_checks:
			url_checks && url_checks.length > 0
				? (url_checks as { detection_name: string; url: string }[])
				: undefined,
		file_checks:
			file_checks && file_checks.length > 0
				? (file_checks as { detection_name: string; file_sha256: string }[])
				: undefined,
		package_checks:
			package_checks && package_checks.length > 0
				? (package_checks as {
						detection_name: string;
						package_name: string;
						package_version?: string;
						package_registry: string;
					}[])
				: undefined,
		pi_checks:
			pi_checks && pi_checks.length > 0
				? (pi_checks as {
						detection_name?: string;
						risk: number;
						model_id: string;
						content_name: string;
						content_snippet?: string;
					}[])
				: undefined,
		amsi_checks:
			amsi_checks && amsi_checks.length > 0
				? (amsi_checks as {
						detection_name: string;
						content_name: string;
						content_snippet?: string;
						amsi_result: number;
					}[])
				: undefined,
	};
}

export function registerFalsePositiveTools(
	server: McpServer,
	opts: { logger: Logger; versionApp: string; branding?: Branding },
): void {
	const logger = opts.logger;
	const versionApp = opts.versionApp;
	const branding = opts.branding ?? defaultBranding;

	server.registerTool(
		"sage_list_audit_entries",
		{
			title: `${branding.name}: List Audit Entries`,
			description: `List recent ${branding.name} runtime, Skill Analyzer, and plugin-scan audit entries. Runtime entries are optionally scoped to a conversation id; skill and plugin-scan entries are global. Plugin-scan findings come from the session-start scan of installed plugins/extensions. Useful for selecting entry_ids to report as false positives.`,
			inputSchema: ListInputSchema,
		},
		async ({ conversation_id, limit }) => {
			const complete = (result: string, data: Record<string, unknown> = {}): void => {
				logger.debug("MCP tool completed", {
					toolName: "sage_list_audit_entries",
					result,
					conversationId: conversation_id,
					...data,
				});
			};
			logger.debug("MCP tool started", {
				toolName: "sage_list_audit_entries",
				conversationId: conversation_id,
				limit,
			});
			try {
				const config = await loadConfig(undefined, logger);
				const outputLimit = limit ?? 500;
				const entries = await getRecentEntries(config.logging, MAX_AUDIT_SCAN_ENTRIES);
				const runtime = entries.filter(isRuntimeVerdictEntry);
				const cachedSkills = await cachedSkillVerdictEntries(config, logger);
				const skills = latestReportableSkillVerdicts(
					[...entries, ...cachedSkills],
					skillCacheTtlMs(config),
				);
				const pluginFindings = dedupePluginScanFindings(flattenPluginScanFindings(entries));

				const inferredConversationId =
					conversation_id ??
					getConversationId(
						runtime
							.slice()
							.reverse()
							.find((e) => !!getConversationId(e)) ?? {},
					);

				if (!inferredConversationId && skills.length === 0 && pluginFindings.length === 0) {
					complete("skipped", { skippedReason: "no_reportable_entries", entriesReturned: 0 });
					return textResult("No reportable runtime, skill, or plugin-scan entries found.", true);
				}

				const filteredRuntime = inferredConversationId
					? runtime.filter((e) => getConversationId(e) === inferredConversationId)
					: [];
				const selected: Array<
					AuditRuntimeVerdictEntry | AuditSkillVerdictEntry | PluginScanFindingEntry
				> = [...filteredRuntime, ...skills, ...pluginFindings]
					.sort((a, b) => getEntryTimestamp(a) - getEntryTimestamp(b))
					.slice(-outputLimit);
				const out = selected.map((entry) => {
					if (isReportableSkillVerdictEntry(entry)) {
						const skillId = entry.skill_id;
						const analyzerVerdict = asString(entry.verdict)?.toUpperCase() ?? "";
						const signal = buildSkillCheckSignal(skillId, analyzerVerdict, asString(entry.job_id));
						return {
							type: "skill_verdict",
							entry_id: getEntryId(entry),
							timestamp: asString(entry.timestamp),
							agent_runtime: asString(entry.agent_runtime),
							skill_id: skillId.toLowerCase(),
							job_id: asString(entry.job_id),
							status: asString(entry.status),
							analyzer_verdict: analyzerVerdict,
							signals: signal ? { skill_checks: [signal] } : {},
						};
					}
					if (entry.type === "plugin_scan") {
						const pluginEntry = entry as PluginScanFindingEntry;
						return {
							type: "plugin_scan",
							entry_id: getEntryId(pluginEntry),
							timestamp: asString(pluginEntry.timestamp),
							agent_runtime: asString(pluginEntry.agent_runtime),
							plugin_key: pluginEntry.plugin_key,
							plugin_version: asString(pluginEntry.plugin_version),
							threat_id: pluginEntry.threat_id,
							// AMSI artifacts are untrusted scanned content (potentially
							// attacker-controlled) — never expose them in model-visible
							// responses; they are retained only in backend submissions.
							...(pluginEntry.threat_id === "AMSI_SCAN" ? {} : { artifact: pluginEntry.artifact }),
							severity: asString(pluginEntry.severity),
							// Session-start findings never block; they surface as a warning.
							// Derived verdict mirrors the skill-verdict mapping so callers can
							// treat deny/ask uniformly.
							verdict: derivedNonRuntimeVerdict(asString(pluginEntry.severity) ?? ""),
							source: asString(pluginEntry.source_file),
							signals: parseRuntimeAuditSignals(pluginEntry.signals, {
								includePiContentSnippet: false,
								includeAmsiContentSnippet: false,
							}),
						};
					}
					const runtimeEntry = entry as AuditRuntimeVerdictEntry;
					return {
						type: "runtime_verdict",
						entry_id: getEntryId(runtimeEntry),
						timestamp: asString(runtimeEntry.timestamp),
						conversation_id: inferredConversationId,
						agent_runtime: asString(runtimeEntry.agent_runtime),
						tool_name: asString(runtimeEntry.tool_name),
						tool_input_summary: asString(runtimeEntry.tool_input_summary),
						verdict: asString(runtimeEntry.verdict),
						severity: asString(runtimeEntry.severity),
						source: asString(runtimeEntry.source),
						user_override: runtimeEntry.user_override,
						// PI snippets are untrusted fetched content. Exclude their raw
						// text from this model-visible response.
						signals: parseRuntimeAuditSignals(runtimeEntry.signals, {
							includePiContentSnippet: false,
							includeAmsiContentSnippet: false,
						}),
						content: readContent(runtimeEntry),
					};
				});

				complete("completed", {
					conversationId: inferredConversationId,
					entriesReturned: out.length,
				});
				return textResult(
					JSON.stringify({ conversation_id: inferredConversationId, entries: out }, null, 2),
				);
			} catch (e) {
				logger.warn("MCP tool failed", {
					toolName: "sage_list_audit_entries",
					error: String(e),
				});
				complete("failed", { error: String(e) });
				return textResult(`Failed to read audit log: ${e}`, true);
			}
		},
	);

	server.registerTool(
		"sage_report_false_positive",
		{
			title: `${branding.name}: Report False Positive`,
			description:
				`Report ${branding.name} runtime, Skill Analyzer, or plugin-scan audit entries as false positives to the backend. Runtime entries are scoped to the current conversation; skill and plugin-scan entries require explicit entry_ids.\n\n` +
				`USAGE — IMPORTANT:\n` +
				`1. ALWAYS call \`sage_list_audit_entries\` FIRST to inspect the audit log and locate the specific runtime, skill, or plugin-scan verdict the user considers a false positive.\n` +
				`2. ALWAYS pass the \`entry_ids\` parameter with just the relevant entry id(s); it is required for skill and plugin-scan entries. Up to ${MAX_EXPLICIT_ENTRIES} entry_ids may be reported per call.\n` +
				`3. Only when entry_id discovery is impossible should \`entry_ids\` be omitted; in that fallback at most ${MAX_IMPLICIT_ENTRIES} most recent deny/ask entries for the conversation are submitted, which may include irrelevant verdicts and floods the backend with noise.`,
			inputSchema: ReportInputSchema,
		},
		async ({
			conversation_id,
			description,
			reasoning,
			agent_runtime_version,
			entry_ids,
			dry_run,
		}) => {
			const complete = (result: string, data: Record<string, unknown> = {}): void => {
				logger.debug("MCP tool completed", {
					toolName: "sage_report_false_positive",
					result,
					conversationId: conversation_id,
					entryIdsCount: entry_ids?.length ?? 0,
					dryRun: dry_run === true,
					...data,
				});
			};
			logger.debug("MCP tool started", {
				toolName: "sage_report_false_positive",
				conversationId: conversation_id,
				entryIdsCount: entry_ids?.length ?? 0,
				dryRun: dry_run === true,
			});
			try {
				const config = await loadConfig(undefined, logger);
				const endpoint = resolveEndpoint("/v2/fp-report");
				const timeoutSeconds = Number(process.env.SAGE_FALSE_POSITIVE_TIMEOUT_SECONDS) || 5;

				// Match the list tool's maximum so every entry it can expose can
				// subsequently be resolved by explicit entry_id.
				const entries = await getRecentEntries(config.logging, MAX_AUDIT_SCAN_ENTRIES);
				const runtime = entries.filter(isRuntimeVerdictEntry);
				const cachedSkills = await cachedSkillVerdictEntries(config, logger);
				const skills = latestReportableSkillVerdicts(
					[...entries, ...cachedSkills],
					skillCacheTtlMs(config),
				);
				// Explicit entry_ids resolve against the full flattened history (not
				// the deduped view), so an id listed in an earlier session stays
				// reportable after a later session-start re-log minted a newer id for
				// the same unchanged finding. Deduped by resolved entry_id first:
				// legacy occurrences share one fallback id, and each id must map to
				// exactly one submitted report.
				const pluginFindings = dedupePluginFindingsById(flattenPluginScanFindings(entries));
				const inferredConversationId =
					conversation_id ??
					getConversationId(
						runtime
							.slice()
							.reverse()
							.find((e) => !!getConversationId(e)) ?? {},
					);

				let filtered: Array<
					AuditRuntimeVerdictEntry | AuditSkillVerdictEntry | PluginScanFindingEntry
				>;
				if (entry_ids && entry_ids.length > 0) {
					if (entry_ids.length > MAX_EXPLICIT_ENTRIES) {
						complete("failed_validation", {
							conversationId: inferredConversationId,
							entryIdsCount: entry_ids.length,
							maxEntries: MAX_EXPLICIT_ENTRIES,
						});
						return textResult(
							`Too many entry_ids (${entry_ids.length}). Provide at most ${MAX_EXPLICIT_ENTRIES} specific entry_ids per report call.`,
							true,
						);
					}
					const wanted = new Set(entry_ids);
					const scopedRuntime = inferredConversationId
						? runtime.filter((e) => getConversationId(e) === inferredConversationId)
						: [];
					// Plugin-scan findings, like skill verdicts, are global: they belong to
					// no conversation, so they are matched by entry_id only and never fall
					// into the implicit deny/ask fallback below.
					filtered = [...scopedRuntime, ...skills, ...pluginFindings].filter((e) => {
						const id = getEntryId(e);
						return id !== undefined && wanted.has(id);
					});
				} else {
					if (!inferredConversationId) {
						complete("skipped", { skippedReason: "no_runtime_entries", reportsCount: 0 });
						return textResult(
							"No runtime_verdict entries found. Skill verdicts and plugin-scan findings must be reported with explicit entry_ids.",
							true,
						);
					}
					filtered = runtime.filter((e) => {
						if (getConversationId(e) !== inferredConversationId) return false;
						const v = asString(e.verdict);
						return v === "deny" || v === "ask";
					});
					if (filtered.length > MAX_IMPLICIT_ENTRIES) {
						filtered = filtered.slice(-MAX_IMPLICIT_ENTRIES);
					}
				}

				if (filtered.length === 0) {
					if (entry_ids && entry_ids.length > 0) {
						complete("skipped", {
							conversationId: inferredConversationId,
							skippedReason: "no_matching_entry_ids",
							reportsCount: 0,
						});
						return textResult(
							"No matching reportable audit entries found for the provided entry_ids. Run sage_list_audit_entries first.",
							true,
						);
					}
					complete("skipped", {
						conversationId: inferredConversationId,
						skippedReason: "no_reportable_entries",
						reportsCount: 0,
					});
					return textResult(
						"No runtime_verdict deny/ask entries found for this conversation to report.",
						true,
					);
				}

				const iid = await getInstallationId().catch(() => undefined);
				if (!iid) {
					logger.warn("MCP tool could not retrieve installation id", {
						toolName: "sage_report_false_positive",
					});
					complete("failed", {
						conversationId: inferredConversationId,
						error: "missing_installation_id",
					});
					return textResult(
						`Failed to retrieve installation id; FP reporting requires a working ${branding.name} install.`,
						true,
					);
				}
				const runtimeVersion =
					agent_runtime_version ??
					HOST_AGENT_RUNTIME_VERSION ??
					process.env.SAGE_AGENT_RUNTIME_VERSION ??
					"unknown";

				const comment = `${description}\n\n${reasoning}`;

				// Optional extended-info enrichment. Loaded once per FP-tool invocation
				// and applied to every report payload. Fail-open: any error inside the
				// loader yields `null`, leaving payloads unchanged.
				const extendedInfo = await loadExtendedInfo(undefined, logger).catch(() => null);

				const reports = filtered
					.map((e) => {
						const isSkill = isReportableSkillVerdictEntry(e);
						const shape = reportEntryShape(e);
						const runtimeEntry = shape.runtimeEntry;
						const entry_id = getEntryId(e);
						const timestamp = asString(e.timestamp) ?? new Date().toISOString();
						const agent_runtime = asString(e.agent_runtime) ?? "unknown";
						const analyzerVerdict = isSkill ? asString(e.verdict)?.toUpperCase() : undefined;

						// Dry-run output is returned directly to the model. Do not expose
						// untrusted PI or AMSI-scanned text there; preserve both only for
						// backend reports.
						const signals = parseRuntimeAuditSignals(e.signals, {
							includePiContentSnippet: !dry_run,
							includeAmsiContentSnippet: !dry_run,
						});
						const content = runtimeEntry ? readContent(runtimeEntry) : {};
						const contentSnippet = runtimeEntry ? readContentSnippet(runtimeEntry) : undefined;

						const bestEffortSignals: Record<string, unknown> = {};
						if (signals.heuristics) bestEffortSignals.heuristics = signals.heuristics;
						if (signals.url_checks) bestEffortSignals.url_checks = signals.url_checks;
						if (signals.file_checks) bestEffortSignals.file_checks = signals.file_checks;
						if (signals.package_checks) bestEffortSignals.package_checks = signals.package_checks;
						if (signals.pi_checks) bestEffortSignals.pi_checks = signals.pi_checks;
						if (signals.amsi_checks) bestEffortSignals.amsi_checks = signals.amsi_checks;
						// Always rebuilt from the authoritative verdict, never copied from
						// the stored signal — a runtime entry carrying `skill_checks` is
						// not something Sage writes, so it is dropped rather than trusted.
						if (isSkill) {
							const signal = analyzerVerdict
								? buildSkillCheckSignal(e.skill_id, analyzerVerdict, asString(e.job_id))
								: undefined;
							if (signal) bestEffortSignals.skill_checks = [signal];
						}

						const baseReportPayload = {
							...buildSageProxyEnvelope({
								iid,
								versionApp,
								agentRuntime: agent_runtime,
								agentRuntimeVersion: runtimeVersion,
								config,
							}),
							block_event: {
								hook_type: shape.hookType,
								tool_type: shape.toolType,
								verdict: shape.verdict,
								user_action: shape.userAction,
								timestamp,
								...(Object.keys(bestEffortSignals).length > 0
									? { signals: bestEffortSignals }
									: {}),
								...(Object.keys(content).length > 0 ? { content } : {}),
								...(contentSnippet && !dry_run ? { content_snippet: contentSnippet } : {}),
							},
							comment,
							event_id: entry_id ?? randomUUID(),
						};

						const reportPayload = mergeExtendedInfo(
							baseReportPayload as unknown as Record<string, unknown>,
							extendedInfo,
						);

						return { entry_id, payload: reportPayload };
					})
					.filter((r) => r.payload);

				if (dry_run) {
					complete("completed", {
						conversationId: inferredConversationId,
						reportsCount: reports.length,
					});
					return textResult(JSON.stringify({ endpoint, reports }, null, 2));
				}

				const results: {
					entry_id?: string;
					ok: boolean;
					status: number;
					bodyText: string;
					report_id?: string;
				}[] = [];
				for (const report of reports) {
					const res = await postMultipart(endpoint, report.payload, timeoutSeconds);
					let report_id: string | undefined;
					try {
						const parsed = JSON.parse(res.bodyText) as Record<string, unknown>;
						if (typeof parsed.report_id === "string") {
							report_id = parsed.report_id;
						}
					} catch {
						// ignore
					}
					results.push({
						entry_id: report.entry_id,
						ok: res.ok,
						status: res.status,
						bodyText: res.bodyText,
						report_id,
					});
				}

				const failed = results.filter((r) => !r.ok);
				if (failed.length > 0) {
					const summary = {
						reported: results.length,
						failed: failed.length,
						failures: failed.slice(0, 5),
					};
					logger.warn("MCP false-positive report submission partially failed", {
						reported: results.length,
						failed: failed.length,
					});
					complete("partial_failure", {
						conversationId: inferredConversationId,
						reported: results.length,
						failed: failed.length,
					});
					return textResult(
						`Some reports failed to submit. Summary:\n${JSON.stringify(summary, null, 2)}`,
						true,
					);
				}

				complete("completed", {
					conversationId: inferredConversationId,
					reported: filtered.length,
				});
				const scope = inferredConversationId
					? ` for conversation_id=${inferredConversationId}`
					: "";
				return textResult(
					`Reported ${filtered.length} audit entr${filtered.length === 1 ? "y" : "ies"}${scope}.`,
				);
			} catch (e) {
				logger.warn("MCP tool failed", {
					toolName: "sage_report_false_positive",
					error: String(e),
				});
				complete("failed", { error: String(e) });
				return textResult(`Failed to report false positive: ${e}`, true);
			}
		},
	);
}
