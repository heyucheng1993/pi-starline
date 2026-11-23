import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import {
	overviewContent,
	parseOverview,
	parseSubmoduleStatus,
	type RepoOverview,
	readOverview,
} from "../extensions/starline/git-overview";
import { renderPillBubble } from "../extensions/starline/pill-bubble";

const row = (xy: string, name: string, sub = "N...") =>
	`1 ${xy} ${sub} 100644 100644 100644 abc def ${name}\0`;
const raw =
	"# branch.oid abcdef012345\0# branch.head topic\0# branch.upstream origin/topic\0# branch.ab +3 -2\0" +
	row("MM", "secret-modified.txt") +
	row("AM", "secret-added.txt") +
	row(".D", "secret-deleted.txt") +
	"2 R. N... 100644 100644 100644 abc def R100 secret-new.txt\0? original filename\0" +
	"? secret-untracked\nname.txt\0" +
	row(".M", "secret-submodule", "S.MU") +
	"u UU N... 100644 100644 100644 100644 aaa bbb ccc secret-conflict\0";
const fixture = (): RepoOverview => ({
	files: parseOverview(raw),
	stashes: 2,
	submodules: {
		total: 4,
		clean: 1,
		dirty: 1,
		changed: 1,
		uninitialized: 1,
		conflicted: 1,
		unknown: 0,
		available: true,
	},
});
const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
const tones: Record<string, number> = {
	muted: 37,
	dim: 90,
	accent: 36,
	success: 32,
	warning: 33,
	error: 31,
};
const theme = {
	fg: (tone: string, text: string) => `\x1b[${tones[tone]}m${text}\x1b[39m`,
	bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
};

describe("repository overview counts", () => {
	it("counts each file once while preserving overlapping change and staging categories", () => {
		expect(parseOverview(raw)).toMatchObject({
			total: 6,
			modified: 2,
			added: 1,
			deleted: 1,
			renamed: 1,
			staged: 3,
			unstaged: 3,
			conflicted: 1,
			untracked: 1,
			submoduleChanges: 1,
			upstream: "origin/topic",
			ahead: 3,
			behind: 2,
		});
	});

	it("does not cap counts at the footer's remembered-path limit", () => {
		expect(
			parseOverview(Array.from({ length: 501 }, (_, i) => row(".M", `file${i}`)).join("")).total,
		).toBe(501);
	});

	it("counts copies and type changes and excludes submodule conflicts from local files", () => {
		const parsed = parseOverview(
			"2 C. N... 100644 100644 100644 abc def C100 copy\0original\0" +
				row("TT", "changed-type") +
				"u UU S... 160000 160000 160000 160000 aaa bbb ccc child\0",
		);
		expect(parsed).toMatchObject({
			total: 2,
			copied: 1,
			typechanged: 1,
			conflicted: 0,
			submoduleChanges: 1,
		});
	});

	it("parses recursive submodule states and paths containing spaces", () => {
		expect(
			parseSubmoduleStatus(
				" abc123 sub one (heads/main)\n+def456 sub one/nested (v1.0)\n-123abc absent\nUabc123 conflicted\n",
			),
		).toEqual([
			{ state: " ", path: "sub one" },
			{ state: "+", path: "sub one/nested" },
			{ state: "-", path: "absent" },
			{ state: "U", path: "conflicted" },
		]);
	});
});

describe("repository overview presentation", () => {
	it("shows only counts in separated local, submodules, and origin sections", () => {
		const content = overviewContent(fixture(), "REBASING 1/2");
		const text = content.body.join("\n");
		expect(text).not.toContain("secret-");
		expect(text).not.toMatch(/Main repo:|changed files?/);
		expect(content.body).toContain("Modified 2 · Added 1 · Removed 1");
		expect(content.body).toContain("Untracked 1 · Renamed 1");
		expect(content.body).toContain("Operation: REBASING 1/2");
		expect(text).toContain("local refs");
		const sub = content.body.findIndex((line) => line.startsWith("── Submodules "));
		const origin = content.body.findIndex((line) => line.startsWith("── Origin "));
		expect(content.body[0]).toMatch(/^── Local /);
		expect(sub).toBeGreaterThan(0);
		expect(origin).toBeGreaterThan(sub);
		expect(content.body[sub - 1]).toBe("");
		expect(content.body[origin - 1]).toBe("");
		expect(content.body.indexOf("Stashes: 2")).toBeLessThan(sub);
		expect(content.body.indexOf("Tracking origin/topic")).toBeGreaterThan(origin);
	});

	it("reports optional categories, unavailable reads, and detached or unborn HEAD", () => {
		const overview = fixture();
		overview.files.copied = 2;
		overview.files.typechanged = 3;
		overview.files.branch = "(detached)";
		overview.stashes = null;
		overview.submodules.available = false;
		expect(overviewContent(overview).body).toEqual(
			expect.arrayContaining([
				"Copied 2 · Type changed 3",
				"Detached HEAD: abcdef01",
				"Stashes: unavailable",
				"Status unavailable / timed out",
			]),
		);
		overview.files.branch = "main";
		overview.files.oid = "(initial)";
		overview.files.upstream = "";
		expect(overviewContent(overview).body).toEqual(
			expect.arrayContaining(["No commits yet", "No upstream configured"]),
		);
	});

	it("uses theme tones and bold values without changing the displayed text", () => {
		const overview = fixture();
		const styled = overviewContent(overview, "REBASING 1/2", theme);
		expect(styled.body.map(strip)).toEqual(overviewContent(overview, "REBASING 1/2").body);
		expect(styled.body[0]).toContain("\x1b[36m\x1b[1mLocal");
		expect(styled.body[1]).toContain("\x1b[33m\x1b[1m2");
		expect(styled.body[1]).toContain("\x1b[32m\x1b[1m1");
		expect(styled.body[1]).toContain("\x1b[31m\x1b[1m1");
		overview.files.modified = 0;
		expect(overviewContent(overview, undefined, theme).body[1]).toContain("\x1b[90m0\x1b[39m");
	});

	it.each([24, 40, 64])("fits styled content and hints within %i columns", (width) => {
		const lines = renderPillBubble({
			content: overviewContent(fixture(), undefined, theme),
			width,
			background: "\x1b[44m",
		});
		for (const line of lines) expect(visibleWidth(line)).toBe(width);
	});
});

describe("readOverview", () => {
	it("reads file counts and clean, dirty, changed-commit, and uninitialized submodules without fetching", async () => {
		const dir = mkdtempSync(join(tmpdir(), "starline-overview-"));
		const git = (cwd: string, ...args: string[]) =>
			execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=", ...args], {
				cwd,
				encoding: "utf8",
				windowsHide: true,
				timeout: 15_000,
				stdio: ["ignore", "pipe", "pipe"],
			});
		const init = (name: string) => {
			const cwd = join(dir, name);
			mkdirSync(cwd);
			git(cwd, "init");
			git(cwd, "config", "user.email", "test@example.invalid");
			git(cwd, "config", "user.name", "Test");
			writeFileSync(join(cwd, "tracked.txt"), "original\n");
			git(cwd, "add", ".");
			git(cwd, "commit", "-m", "initial");
			return cwd;
		};
		try {
			const child = init("child-source");
			const repo = init("main");
			git(repo, "-c", "protocol.file.allow=always", "submodule", "add", child, "child module");
			git(repo, "commit", "-am", "add submodule");
			const index = readFileSync(join(repo, ".git", "index"));
			let overview = await readOverview(repo);
			expect(readFileSync(join(repo, ".git", "index"))).toEqual(index);
			expect(overview.files.total).toBe(0);
			expect(overview.stashes).toBe(0);
			expect(overview.submodules).toMatchObject({ total: 1, clean: 1, available: true });
			writeFileSync(join(repo, "tracked.txt"), "modified\n");
			writeFileSync(join(repo, "added.txt"), "added\n");
			git(repo, "add", "added.txt");
			mkdirSync(join(repo, "untracked directory"));
			writeFileSync(join(repo, "untracked directory", "one"), "1");
			writeFileSync(join(repo, "untracked directory", "two"), "2");
			writeFileSync(join(repo, "child module", "untracked.txt"), "dirty\n");
			overview = await readOverview(repo);
			expect(overview.files).toMatchObject({ total: 4, modified: 1, added: 1, untracked: 2 });
			expect(overview.submodules).toMatchObject({ dirty: 1, clean: 0 });
			git(repo, "stash", "push", "-m", "private stash message");
			expect((await readOverview(repo)).stashes).toBe(1);
			const checkout = join(repo, "child module");
			git(
				checkout,
				"-c",
				"user.name=Test",
				"-c",
				"user.email=test@example.invalid",
				"commit",
				"--allow-empty",
				"-m",
				"different commit",
			);
			expect((await readOverview(repo)).submodules.changed).toBe(1);
			git(repo, "submodule", "deinit", "-f", "--all");
			overview = await readOverview(repo);
			expect(overview.submodules).toMatchObject({ uninitialized: 1, dirty: 0 });
			const plain = init("no-submodules");
			expect((await readOverview(plain)).submodules.total).toBe(0);
			const unborn = join(dir, "unborn");
			mkdirSync(unborn);
			git(unborn, "init");
			expect((await readOverview(unborn)).files.oid).toBe("(initial)");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 120_000);
});
