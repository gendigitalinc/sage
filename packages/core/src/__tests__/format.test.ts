import { describe, expect, it } from "vitest";
import { formatSessionStartMessage } from "../format.js";
import type { PluginFinding, PluginScanResult } from "../types.js";

function makeScanResult(artifact: string): PluginScanResult {
	const finding: PluginFinding = {
		threatId: "URL_CHECK",
		title: "Malicious URL (malware/misc)",
		severity: "critical",
		artifact,
		sourceFile: "URL check",
	};
	return {
		plugin: {
			key: "user/test-plugin@1.0.0",
			installPath: "/tmp/x",
			version: "1.0.0",
			lastUpdated: "",
		},
		findings: [finding],
	};
}

describe("formatSessionStartMessage artifact display", () => {
	it("truncates finding artifacts longer than 200 characters in the banner", () => {
		const longUrl = `https://example.com/${"a".repeat(300)}`;
		const msg = formatSessionStartMessage("1.0.0", {
			scanResults: [makeScanResult(longUrl)],
			versionCheck: null,
			notices: [],
		});
		expect(msg).not.toContain(longUrl);
		expect(msg).toContain(longUrl.slice(0, 200));
		// Truncation marker after exactly 200 characters.
		expect(msg).toContain(`${longUrl.slice(0, 200)}…`);
	});

	it("shows short artifacts verbatim", () => {
		const shortUrl = "https://dash.example.com/";
		const msg = formatSessionStartMessage("1.0.0", {
			scanResults: [makeScanResult(shortUrl)],
			versionCheck: null,
			notices: [],
		});
		expect(msg).toContain(shortUrl);
		expect(msg).not.toContain("…");
	});
});
