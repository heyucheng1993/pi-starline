import { afterEach, describe, expect, it, vi } from "vitest";
import { copilotUsageLines, readCopilotUsage } from "../extensions/starline/copilot-usage";

vi.mock("node:fs/promises", () => ({ readFile: vi.fn() }));

import { readFile } from "node:fs/promises";

const raw = {
	copilot_plan: "business",
	token_based_billing: true,
	quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
	quota_snapshots: {
		premium_interactions: {
			credits_used: 25,
			entitlement: 100,
			quota_remaining: 75.5,
			percent_remaining: 75,
			overage_permitted: true,
			timestamp_utc: "2026-12-01T12:30:19Z",
		},
	},
};

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetAllMocks();
});

describe("Copilot usage", () => {
	it("shows only a consumed progress bar, credits and reset date", () => {
		expect(copilotUsageLines(raw)).toEqual([
			`${"█".repeat(5)}${"░".repeat(15)} 25%`,
			"25 / 100 credits",
			"Resets: 2027-01-01",
		]);
	});
	it("supports legacy requests, missing quotas and unlimited plans", () => {
		expect(
			copilotUsageLines({
				quota_snapshots: { premium_interactions: { entitlement: 300, remaining: 240 } },
			}),
		).toEqual([`${"█".repeat(4)}${"░".repeat(16)} 20%`, "60 / 300 premium requests"]);
		expect(copilotUsageLines(null)).toEqual(["Usage unavailable"]);
		expect(
			copilotUsageLines({ quota_snapshots: { premium_interactions: { unlimited: true } } }),
		).toEqual(["Unlimited premium requests"]);
		expect(
			copilotUsageLines({
				quota_snapshots: { premium_interactions: { remaining: -1, entitlement: "100" } },
			}),
		).toEqual(["Usage unavailable"]);
	});
	it("bounds the bar at zero/full without hiding over-budget usage", () => {
		for (const remaining of [0, 100]) {
			expect(
				copilotUsageLines({
					quota_snapshots: { premium_interactions: { percent_remaining: remaining } },
				})[0],
			).toBe(`${(remaining === 0 ? "█" : "░").repeat(20)} ${100 - remaining}%`);
		}
		expect(
			copilotUsageLines({
				token_based_billing: true,
				quota_snapshots: { premium_interactions: { credits_used: 120, entitlement: 100 } },
			})[0],
		).toBe(`${"█".repeat(20)} 120%`);
	});
	it("uses the GitHub OAuth token in a bounded read-only request", async () => {
		vi.mocked(readFile).mockResolvedValue(
			JSON.stringify({ "github-copilot": { type: "oauth", refresh: "test-secret" } }),
		);
		const request = vi.fn().mockResolvedValue(new Response(JSON.stringify(raw)));
		vi.stubGlobal("fetch", request);
		expect(await readCopilotUsage(new AbortController().signal)).toEqual(copilotUsageLines(raw));
		expect(request).toHaveBeenCalledWith(
			"https://api.github.com/copilot_internal/user",
			expect.objectContaining({
				method: "GET",
				redirect: "error",
				signal: expect.any(AbortSignal),
				headers: expect.objectContaining({ Authorization: "token test-secret" }),
			}),
		);
	});
	it("never exposes credentials or response bodies in errors", async () => {
		vi.mocked(readFile).mockResolvedValue(
			JSON.stringify({ "github-copilot": { type: "oauth", refresh: "test-secret" } }),
		);
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("test-secret", { status: 403 })));
		await expect(readCopilotUsage(new AbortController().signal)).rejects.toThrow(
			"Copilot usage unavailable (HTTP 403). Try again later.",
		);
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("test-secret")));
		await expect(readCopilotUsage(new AbortController().signal)).rejects.toThrow(
			"Copilot usage request cancelled, timed out, or could not connect.",
		);
	});
	it("does not make a request without a Copilot OAuth login", async () => {
		vi.mocked(readFile).mockResolvedValue("{}");
		const request = vi.fn();
		vi.stubGlobal("fetch", request);
		await expect(readCopilotUsage(new AbortController().signal)).rejects.toThrow(
			"No Copilot OAuth login found",
		);
		expect(request).not.toHaveBeenCalled();
	});
});
