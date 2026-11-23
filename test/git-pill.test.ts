import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyGitStatus } from "../extensions/starline/git";
import { setActiveGitStatus } from "../extensions/starline/git-live";
import {
	parseOverview,
	type RepoOverview,
	readOverview,
} from "../extensions/starline/git-overview";
import { pillActionFor } from "../extensions/starline/pill-actions";
import type { PillBubbleContent } from "../extensions/starline/pill-bubble";

const bubble = vi.hoisted(() => ({
	source: undefined as (() => PillBubbleContent) | undefined,
	open: true,
	refresh: vi.fn(),
	closed: undefined as (() => void) | undefined,
}));
vi.mock("../extensions/starline/git-overview", async (importOriginal) => ({
	...(await importOriginal<typeof import("../extensions/starline/git-overview")>()),
	readOverview: vi.fn(),
}));
vi.mock("../extensions/starline/pill-bubble", async (importOriginal) => ({
	...(await importOriginal<typeof import("../extensions/starline/pill-bubble")>()),
	showPillBubble: vi.fn((_ctx, source) => {
		bubble.source = source;
		return {
			isOpen: () => bubble.open,
			refresh: bubble.refresh,
			onClose: (callback: () => void) => {
				bubble.closed = callback;
			},
		};
	}),
}));

const fixture = (): RepoOverview => ({
	files: parseOverview("# branch.head main\0# branch.oid abc1234\0? private-file.txt\0"),
	stashes: 2,
	submodules: {
		total: 0,
		clean: 0,
		dirty: 0,
		changed: 0,
		uninitialized: 0,
		conflicted: 0,
		unknown: 0,
		available: true,
	},
});
const theme = { fg: (_tone: string, text: string) => text };
const click = (currentTheme = theme) => {
	const ctx = { cwd: "/project", ui: { theme: currentTheme } };
	const action = pillActionFor("git");
	expect(action).toBeTypeOf("function");
	void action?.({ ctx: ctx as never, via: "click" });
	return ctx;
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	bubble.source = undefined;
	bubble.open = true;
	bubble.closed = undefined;
	vi.mocked(readOverview).mockResolvedValue(fixture());
});
afterEach(() => {
	bubble.open = false;
	bubble.closed?.();
	vi.clearAllTimers();
	vi.useRealTimers();
	setActiveGitStatus(undefined);
});

describe("git pill overview action", () => {
	it("opens immediately with loading content, then shows counts without paths", async () => {
		setActiveGitStatus({ ...emptyGitStatus(), gitStateLabel: "REBASING" });
		click();
		expect(bubble.source?.().body.join("\n")).toContain("Reading file counts");
		await vi.advanceTimersByTimeAsync(0);
		const content = bubble.source?.();
		expect(content?.title).toBe("Repository overview");
		expect(content?.body).toContain("Untracked 1 · Renamed 0");
		expect(content?.body).toContain("Operation: REBASING");
		expect(content?.body.join("\n")).not.toContain("private-file");
		expect(bubble.refresh).toHaveBeenCalledOnce();
	});

	it("reports failed reads without an unhandled rejection", async () => {
		vi.mocked(readOverview).mockRejectedValue(new Error("git unavailable"));
		click();
		await vi.advanceTimersByTimeAsync(0);
		expect(bubble.source?.().body).toEqual(["Repository status unavailable / timed out."]);
	});

	it("resolves theme colors again when the open bubble renders", async () => {
		const ctx = click();
		await vi.advanceTimersByTimeAsync(0);
		ctx.ui.theme = { fg: (tone, text) => `<${tone}>${text}</${tone}>` };
		expect(bubble.source?.().body[0]).toContain("<accent>Local</accent>");
	});

	it("refreshes only every thirty seconds and stops when closed", async () => {
		click();
		await vi.advanceTimersByTimeAsync(29_000);
		expect(readOverview).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(readOverview).toHaveBeenCalledTimes(2);
		bubble.open = false;
		bubble.closed?.();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(readOverview).toHaveBeenCalledTimes(2);
	});

	it("does not start overlapping reads or repaint after a pending read closes", async () => {
		let resolve: ((overview: RepoOverview) => void) | undefined;
		vi.mocked(readOverview).mockReturnValue(
			new Promise((done) => {
				resolve = done;
			}),
		);
		click();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(readOverview).toHaveBeenCalledOnce();
		bubble.open = false;
		bubble.closed?.();
		resolve?.(fixture());
		await vi.advanceTimersByTimeAsync(0);
		expect(bubble.refresh).not.toHaveBeenCalled();
	});
});
