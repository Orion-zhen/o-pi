import type { SearchExcerpt } from "../harness/session/history/match-search-terms.ts";

export interface SessionSearchHit {
	path: string;
	source: "title" | "user" | "assistant";
	excerpt: SearchExcerpt;
}

export interface SessionSearchPage {
	hits: SessionSearchHit[];
	scanned: number;
	total: number;
	done: boolean;
}
