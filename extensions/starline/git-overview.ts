import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ThemeLike } from "./style";

const exec = promisify(execFile);

/** No paths or stash messages are retained by the overview. Counts are uncapped. */
export function parseOverview(text: string) {
	const result = {
		branch: "HEAD",
		upstream: "",
		oid: "",
		ahead: 0,
		behind: 0,
		total: 0,
		modified: 0,
		added: 0,
		deleted: 0,
		renamed: 0,
		copied: 0,
		typechanged: 0,
		conflicted: 0,
		untracked: 0,
		staged: 0,
		unstaged: 0,
		submoduleChanges: 0,
	};
	const records = text.split("\0");
	for (let i = 0; i < records.length; i++) {
		const line = records[i];
		if (line.startsWith("# branch.head ")) result.branch = line.slice(14);
		else if (line.startsWith("# branch.upstream ")) result.upstream = line.slice(18);
		else if (line.startsWith("# branch.oid ")) result.oid = line.slice(13);
		else if (line.startsWith("# branch.ab ")) {
			const ab = /\+(\d+) -(\d+)/.exec(line);
			if (ab) {
				result.ahead = Number(ab[1]);
				result.behind = Number(ab[2]);
			}
		} else if (line.startsWith("? ")) {
			result.total++;
			result.untracked++;
		} else if (/^[12u] /.test(line)) {
			const [, xy, sub] = line.split(" ");
			// Rename/copy records have a second NUL-delimited original path.
			if (line[0] === "2") i++;
			if (sub?.startsWith("S")) {
				result.submoduleChanges++;
				continue;
			}
			result.total++;
			if (line[0] === "u") {
				result.conflicted++;
				continue;
			}
			if (xy[0] !== ".") result.staged++;
			if (xy[1] !== ".") result.unstaged++;
			if (xy.includes("M")) result.modified++;
			if (xy.includes("A")) result.added++;
			if (xy.includes("D")) result.deleted++;
			if (xy.includes("R")) result.renamed++;
			if (xy.includes("C")) result.copied++;
			if (xy.includes("T")) result.typechanged++;
		}
	}
	return result;
}

async function git(cwd: string, args: string[], timeout = 15_000): Promise<string> {
	const { stdout } = await exec("git", args, {
		cwd,
		env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
		timeout,
		maxBuffer: 32 * 1024 * 1024,
		encoding: "utf8",
		windowsHide: true,
	});
	return stdout;
}

export function parseSubmoduleStatus(text: string) {
	return text.split(/\r?\n/).flatMap((line) => {
		const match = /^([ +\-U])([0-9a-f]+) (.*?)(?: \([^\r\n]*\))?$/.exec(line);
		return match ? [{ state: match[1], path: match[3] }] : [];
	});
}

export async function readOverview(cwd: string) {
	const [raw, root, stashes] = await Promise.all([
		git(cwd, [
			"status",
			"--porcelain=2",
			"--branch",
			"-z",
			"--untracked-files=all",
			"--ignore-submodules=none",
		]),
		git(cwd, ["rev-parse", "--show-toplevel"]),
		git(cwd, ["stash", "list", "--format=%gd"]).then(
			(text) => text.split(/\r?\n/).filter(Boolean).length,
			() => null,
		),
	]);
	const files = parseOverview(raw);
	const submodules = {
		total: 0,
		clean: 0,
		dirty: 0,
		changed: 0,
		uninitialized: 0,
		conflicted: 0,
		unknown: 0,
		available: true,
	};
	try {
		const entries = parseSubmoduleStatus(
			await git(root.trim(), ["submodule", "status", "--recursive"], 30_000),
		);
		submodules.total = entries.length;
		let next = 0;
		// Bound subprocess concurrency for repositories with many submodules.
		await Promise.all(
			Array.from({ length: Math.min(4, entries.length) }, async () => {
				while (next < entries.length) {
					const entry = entries[next++];
					if (entry.state === "-") {
						submodules.uninitialized++;
						continue;
					}
					if (entry.state === "U") {
						submodules.conflicted++;
						continue;
					}
					if (entry.state === "+") submodules.changed++;
					try {
						const dirty =
							(
								await git(join(root.trim(), entry.path), [
									"status",
									"--porcelain=2",
									"-z",
									"--untracked-files=normal",
									"--ignore-submodules=none",
								])
							).length > 0;
						if (dirty) submodules.dirty++;
						else if (entry.state === " ") submodules.clean++;
					} catch {
						submodules.unknown++;
					}
				}
			}),
		);
	} catch {
		submodules.available = false;
	}
	return { files, stashes, submodules };
}

export type RepoOverview = Awaited<ReturnType<typeof readOverview>>;

const COUNT_TONES: Record<string, string> = {
	Modified: "warning",
	Added: "success",
	Removed: "error",
	Untracked: "warning",
	Renamed: "accent",
	Staged: "success",
	Unstaged: "warning",
	Conflicts: "error",
	Copied: "accent",
	"Type changed": "warning",
	"Stashes:": "accent",
	Total: "accent",
	Clean: "success",
	Dirty: "warning",
	"Different commit": "warning",
	Uninitialized: "warning",
	"Submodule checks unavailable:": "warning",
	Ahead: "success",
	Behind: "warning",
};

/** Apply semantic colors without changing the text, widths, or overview layout. */
function toneOverviewLine(line: string, theme: ThemeLike): string {
	const fg = (tone: string, text: string) => theme.fg(tone, text);
	const bold = (text: string) => theme.bold?.(text) ?? text;
	const heading = /^── (Local|Submodules|Origin) (─+)$/.exec(line);
	if (heading)
		return `${fg("dim", "──")} ${fg("accent", bold(heading[1]))} ${fg("dim", heading[2])}`;
	if (!line) return line;
	if (line.startsWith("Tracking "))
		return `${fg("muted", "Tracking")} ${fg("accent", line.slice(9))}`;
	if (line.startsWith("Operation: "))
		return `${fg("muted", "Operation:")} ${fg("warning", bold(line.slice(11)))}`;
	if (line.startsWith("Detached HEAD: "))
		return `${fg("warning", "Detached HEAD:")} ${fg("accent", line.slice(15))}`;
	if (/unavailable|timed out|No upstream|No commits/.test(line) && !/\d/.test(line))
		return fg("warning", line);
	if (line === "None") return fg("dim", line);
	// Split rather than recolor a styled string, so separators cannot override
	// the counts and ANSI resets never leak into neighboring values.
	return line
		.split(" · ")
		.map((part) => {
			const match = /^(.*?) (\d+)(.*)$/.exec(part);
			if (!match || !(match[1] in COUNT_TONES)) return fg("muted", part);
			const [, label, value, suffix] = match;
			const number = Number(value) === 0 ? fg("dim", value) : fg(COUNT_TONES[label], bold(value));
			return `${fg("muted", label)} ${number}${fg("dim", suffix)}`;
		})
		.join(fg("dim", " · "));
}

/** Theme is optional so plain-text output and tests keep the same readable labels. */
export function overviewContent(overview: RepoOverview, operation?: string, theme?: ThemeLike) {
	const { files: f, stashes, submodules: s } = overview;
	const body = [
		"── Local ───────────────────────────",
		`Modified ${f.modified} · Added ${f.added} · Removed ${f.deleted}`,
		`Untracked ${f.untracked} · Renamed ${f.renamed}`,
		`Staged ${f.staged} · Unstaged ${f.unstaged} · Conflicts ${f.conflicted}`,
	];
	if (f.copied || f.typechanged) body.push(`Copied ${f.copied} · Type changed ${f.typechanged}`);
	if (operation) body.push(`Operation: ${operation}`);
	if (f.branch === "(detached)") body.push(`Detached HEAD: ${f.oid.slice(0, 8)}`);
	else if (f.oid === "(initial)") body.push("No commits yet");
	body.push(`Stashes: ${stashes ?? "unavailable"}`);
	body.push("", "── Submodules ──────────────────────");
	if (!s.available) body.push("Status unavailable / timed out");
	else if (!s.total) body.push("None");
	else {
		body.push(`Total ${s.total} (recursive) · Clean ${s.clean}`);
		body.push(`Dirty ${s.dirty} · Different commit ${s.changed}`);
		body.push(`Uninitialized ${s.uninitialized} · Conflicts ${s.conflicted}`);
		if (s.unknown) body.push(`Submodule checks unavailable: ${s.unknown}`);
	}
	body.push("", "── Origin ──────────────────────────");
	body.push(f.upstream ? `Tracking ${f.upstream}` : "No upstream configured");
	if (f.upstream) body.push(`Ahead ${f.ahead} · Behind ${f.behind} (local refs)`);
	return {
		title: "Repository overview",
		body: theme ? body.map((line) => toneOverviewLine(line, theme)) : body,
		hint: "Counts may overlap · submodule files excluded",
	};
}
