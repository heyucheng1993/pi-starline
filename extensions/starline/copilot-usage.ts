/** Read-only Copilot account quota. Internal client API; never a session estimate. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue =>
	value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as RecordValue)
		: {};
const number = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const fmt = (value: number): string => value.toLocaleString("en-US", { maximumFractionDigits: 2 });
// Remote metadata is plain terminal text, never terminal control sequences.
const text = (value: unknown): string =>
	typeof value === "string" ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, "").slice(0, 100) : "";

export function copilotUsageLines(raw: unknown): string[] {
	const data = record(raw);
	const quota = record(record(data.quota_snapshots).premium_interactions);
	const lines: string[] = [];
	const credits = quota.token_based_billing === true || data.token_based_billing === true;
	const unit = credits ? "credits" : "premium requests";
	const reportedUsed = credits ? number(quota.credits_used) : undefined;
	const entitlement = number(quota.entitlement);
	const remaining = number(quota.quota_remaining) ?? number(quota.remaining);
	const percent = number(quota.percent_remaining);
	const used =
		reportedUsed ??
		(entitlement !== undefined && remaining !== undefined
			? Math.max(0, entitlement - remaining)
			: undefined);
	if (quota.unlimited === true) {
		lines.push(used !== undefined ? `${fmt(used)} ${unit} · unlimited` : `Unlimited ${unit}`);
	} else {
		const usagePercent =
			used !== undefined && entitlement !== undefined && entitlement > 0
				? (used / entitlement) * 100
				: percent !== undefined && percent <= 100
					? 100 - percent
					: undefined;
		if (usagePercent !== undefined) {
			const filled = Math.round((Math.min(100, Math.max(0, usagePercent)) / 100) * 20);
			lines.push(`${"█".repeat(filled)}${"░".repeat(20 - filled)} ${fmt(usagePercent)}%`);
		}
		if (used !== undefined)
			lines.push(
				entitlement !== undefined
					? `${fmt(used)} / ${fmt(entitlement)} ${unit}`
					: `${fmt(used)} ${unit}`,
			);
		else if (remaining !== undefined) lines.push(`${fmt(remaining)} ${unit} left`);
		if (lines.length === 0) lines.push("Usage unavailable");
	}
	const reset =
		text(data.quota_reset_date_utc).match(/^\d{4}-\d{2}-\d{2}/)?.[0] ||
		text(data.quota_reset_date).match(/^\d{4}-\d{2}-\d{2}/)?.[0];
	if (reset) lines.push(`Resets: ${reset}`);
	return lines;
}

export async function readCopilotUsage(signal: AbortSignal): Promise<string[]> {
	// Pi's resolved provider key is a short-lived inference token. The usage
	// endpoint requires the underlying GitHub OAuth token (stored as refresh).
	// Read only this provider; never log, persist, or include credentials in errors.
	let credential: RecordValue;
	try {
		const auth = record(JSON.parse(await readFile(join(getAgentDir(), "auth.json"), "utf8")));
		credential = record(auth["github-copilot"]);
	} catch {
		throw new Error("Could not read Pi's Copilot login. Try /login github-copilot.");
	}
	if (credential.type !== "oauth" || typeof credential.refresh !== "string" || !credential.refresh)
		throw new Error("No Copilot OAuth login found. Use /login github-copilot.");
	let host = "api.github.com";
	if (typeof credential.enterpriseUrl === "string" && credential.enterpriseUrl.trim()) {
		const domain = credential.enterpriseUrl.trim();
		const url = new URL(domain.includes("://") ? domain : `https://${domain}`);
		if (url.protocol !== "https:" || url.username || url.password || url.port)
			throw new Error("Unsupported Copilot enterprise domain.");
		host = `api.${url.hostname}`;
	}
	let response: Response;
	try {
		response = await fetch(`https://${host}/copilot_internal/user`, {
			method: "GET",
			redirect: "error",
			signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
			headers: {
				Authorization: `token ${credential.refresh}`,
				Accept: "application/json",
				"User-Agent": "GitHubCopilotChat/0.35.0",
				"Editor-Version": "vscode/1.107.0",
				"Editor-Plugin-Version": "copilot-chat/0.35.0",
				"Copilot-Integration-Id": "vscode-chat",
			},
		});
	} catch {
		throw new Error("Copilot usage request cancelled, timed out, or could not connect.");
	}
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(
			response.status === 401
				? "Copilot login expired. Use /login github-copilot."
				: `Copilot usage unavailable (HTTP ${response.status}). Try again later.`,
		);
	}
	try {
		return copilotUsageLines(await response.json());
	} catch {
		throw new Error("GitHub returned an unreadable usage response.");
	}
}
