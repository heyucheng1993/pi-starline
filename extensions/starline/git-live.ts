/**
 * The git state the last project refresh produced.
 *
 * The footer draws from it every render; the overview bubble uses its operation
 * label alongside fresh, on-demand file counts and recursive submodule checks.
 * `index.ts` sets it once per session (the state object is mutated in place) and
 * clears it on shutdown so a later bubble does not reuse a stale operation label.
 */

import type { GitStatusSummary } from "./git";

let current: GitStatusSummary | undefined;

export function setActiveGitStatus(status: GitStatusSummary | undefined): void {
	current = status;
}

export function activeGitStatus(): GitStatusSummary | undefined {
	return current;
}
