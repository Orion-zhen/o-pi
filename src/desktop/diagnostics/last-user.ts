import type { HistoryEntry } from "../../protocol/messages.ts";

export function lastUser(entries: HistoryEntry[]) {
	for (let i = entries.length - 1; i >= 0; i--) {
		const user = entries[i]?.messages.findLast(message => message.role === "user");
		if (user) return user;
	}
}
