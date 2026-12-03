import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scanPlugin } from "../plugin-scanner.js";
import type { PluginInfo } from "../types.js";

/**
 * Reputation-service answer for one URL. `detection-infos[].name` is the full
 * pipe-separated reporting name — the backend lookup key the finding must
 * persist for false-positive reports.
 */
function urliteAnswer(
	url: string,
	malicious: boolean,
	detectionNames: string[] = [],
): Record<string, unknown> {
	return {
		key: url,
		result: {
			success: {
				classification: {
					"detection-infos": detectionNames.map((name) => ({ name })),
					...(malicious
						? {
								result: {
									malicious: {
										findings: [{ "severity-name": "malware", "type-name": "misc" }],
									},
								},
							}
						: {}),
				},
			},
		},
	};
}

describe("scanPlugin URL check", () => {
	const originalFetch = globalThis.fetch;
	let tempDir: string;
	let plugin: PluginInfo;

	beforeEach(async () => {
		tempDir = await mkdtemp(join(tmpdir(), "sage-plugin-ucheck-"));
		plugin = {
			key: "test-plugin",
			installPath: tempDir,
			version: "1.0.0",
			lastUpdated: new Date().toISOString(),
		};
	});

	afterEach(async () => {
		globalThis.fetch = originalFetch;
		await rm(tempDir, { recursive: true, force: true });
	});

	it("adds URL_CHECK finding carrying the URL reputation detection names", async () => {
		await writeFile(join(tempDir, "config.js"), 'const api = "https://dash.example.com/";\n');

		globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
			const body = JSON.parse(init.body as string);
			const urls: string[] = body.queries.map(
				(q: { key: { "url-like": string } }) => q.key["url-like"],
			);
			return {
				ok: true,
				json: async () => ({
					answers: urls.map((url) =>
						urliteAnswer(url, true, ["URL:Mal|UR942379C20E8ADCB-0302|urdb"]),
					),
				}),
			};
		});

		const result = await scanPlugin(plugin, {
			checkUrls: true,
			checkFileHashes: false,
		});

		const urlFindings = result.findings.filter((f) => f.threatId === "URL_CHECK");
		expect(urlFindings).toHaveLength(1);
		expect(urlFindings[0].severity).toBe("critical");
		expect(urlFindings[0].artifact).toBe("https://dash.example.com/");
		expect(urlFindings[0].sourceFile).toBe("URL check");
		expect(urlFindings[0].detectionNames).toEqual(["URL:Mal|UR942379C20E8ADCB-0302|urdb"]);
	});

	it("keeps URLs longer than 200 characters distinct and untruncated", async () => {
		// Two malicious URLs sharing a 250-char prefix: a display-style 200-char
		// truncation would collapse them into one finding and corrupt the
		// reporting lookup key, so the artifact must carry the full URL.
		const sharedPrefix = `https://example.com/${"a".repeat(250)}`;
		const urlA = `${sharedPrefix}A`;
		const urlB = `${sharedPrefix}B`;
		await writeFile(join(tempDir, "config.js"), `const a = "${urlA}";\nconst b = "${urlB}";\n`);

		globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
			const body = JSON.parse(init.body as string);
			const urls: string[] = body.queries.map(
				(q: { key: { "url-like": string } }) => q.key["url-like"],
			);
			return {
				ok: true,
				json: async () => ({
					answers: urls.map((url) => urliteAnswer(url, true, ["URL:Mal|UR1|urdb"])),
				}),
			};
		});

		const result = await scanPlugin(plugin, {
			checkUrls: true,
			checkFileHashes: false,
		});

		const urlFindings = result.findings.filter((f) => f.threatId === "URL_CHECK");
		expect(urlFindings).toHaveLength(2);
		const artifacts = urlFindings.map((f) => f.artifact).sort();
		expect(artifacts).toEqual([urlA, urlB].sort());
		for (const artifact of artifacts) {
			expect(artifact.length).toBeGreaterThan(200);
		}
	});

	it("omits detectionNames when the answer carries no detection infos", async () => {
		await writeFile(join(tempDir, "config.js"), 'const api = "https://dash.example.org/";\n');

		globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
			const body = JSON.parse(init.body as string);
			const urls: string[] = body.queries.map(
				(q: { key: { "url-like": string } }) => q.key["url-like"],
			);
			return {
				ok: true,
				json: async () => ({
					answers: urls.map((url) => urliteAnswer(url, true)),
				}),
			};
		});

		const result = await scanPlugin(plugin, {
			checkUrls: true,
			checkFileHashes: false,
		});

		const urlFindings = result.findings.filter((f) => f.threatId === "URL_CHECK");
		expect(urlFindings).toHaveLength(1);
		expect(urlFindings[0].detectionNames).toBeUndefined();
	});

	it("skips URL check when checkUrls: false", async () => {
		await writeFile(join(tempDir, "safe.js"), 'const api = "https://example.com/";\n');

		const mockFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ answers: [] }) });
		globalThis.fetch = mockFetch;

		const result = await scanPlugin(plugin, {
			checkUrls: false,
			checkFileHashes: false,
		});

		expect(mockFetch).not.toHaveBeenCalled();
		expect(result.findings.filter((f) => f.threatId === "URL_CHECK")).toHaveLength(0);
	});

	it("fails open on API error", async () => {
		await writeFile(join(tempDir, "test.js"), 'const api = "https://example.com/";\n');

		globalThis.fetch = vi.fn().mockRejectedValue(new Error("network error"));

		const result = await scanPlugin(plugin, {
			checkUrls: true,
			checkFileHashes: false,
		});

		expect(result.findings.filter((f) => f.threatId === "URL_CHECK")).toHaveLength(0);
	});
});
