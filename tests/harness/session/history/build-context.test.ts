import { describe, expect, it } from "vitest";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { buildSessionProjection, buildContextEntries } from "../../../../src/harness/session/history/projection.ts";
import {
	type BranchSummaryEntry,
	type CompactionEntry,
	type CustomEntry,
	type ModelChangeEntry,
	type SessionEntry,
	type SessionMessageEntry,
	type ThinkingLevelChangeEntry,
} from "../../../../src/harness/session/history/types.ts";

function msg(id: string, parentId: string | null, role: "user" | "assistant", text: string): SessionMessageEntry {
	const base = { type: "message" as const, id, parentId, timestamp: "2025-01-01T00:00:00Z" };
	if (role === "user") {
		return { ...base, message: { role, content: text, timestamp: 1 } };
	}
	return {
		...base,
		message: {
			role,
			content: [{ type: "text", text }],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "claude-test",
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: 1,
		},
	};
}

function compaction(id: string, parentId: string | null, summary: string, firstKeptEntryId: string): CompactionEntry {
	return {
		type: "compaction",
		id,
		parentId,
		timestamp: "2025-01-01T00:00:00Z",
		summary,
		firstKeptEntryId,
		tokensBefore: 1000,
	};
}

function branchSummary(id: string, parentId: string | null, summary: string, fromId: string): BranchSummaryEntry {
	return { type: "branch_summary", id, parentId, timestamp: "2025-01-01T00:00:00Z", summary, fromId };
}

function custom(id: string, parentId: string | null, customType: string, data?: unknown): CustomEntry {
	return { type: "custom", id, parentId, timestamp: "2025-01-01T00:00:00Z", customType, data };
}

function thinkingLevel(id: string, parentId: string | null, level: string): ThinkingLevelChangeEntry {
	return { type: "thinking_level_change", id, parentId, timestamp: "2025-01-01T00:00:00Z", thinkingLevel: level };
}

function modelChange(id: string, parentId: string | null, provider: string, modelId: string): ModelChangeEntry {
	return { type: "model_change", id, parentId, timestamp: "2025-01-01T00:00:00Z", provider, modelId };
}

describe("buildSessionProjection", () => {
	describe("trivial cases", () => {
		it("empty entries returns empty context", () => {
			const ctx = buildSessionProjection([]);
			expect(ctx.messages).toEqual([]);
			expect(ctx.thinkingLevel).toBe("off");
			expect(ctx.model).toBeNull();
		});

		it("single user message", () => {
			const entries: SessionEntry[] = [msg("1", null, "user", "hello")];
			const ctx = buildSessionProjection(entries);
			expect(ctx.messages).toHaveLength(1);
			expect(ctx.messages[0]?.role).toBe("user");
		});

		it("simple conversation", () => {
			const entries: SessionEntry[] = [
				msg("1", null, "user", "hello"),
				msg("2", "1", "assistant", "hi there"),
				msg("3", "2", "user", "how are you"),
				msg("4", "3", "assistant", "great"),
			];
			const ctx = buildSessionProjection(entries);
			expect(ctx.messages).toHaveLength(4);
			expect(ctx.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
		});

		it("tracks thinking level changes", () => {
			const entries: SessionEntry[] = [
				msg("1", null, "user", "hello"),
				thinkingLevel("2", "1", "high"),
				msg("3", "2", "assistant", "thinking hard"),
			];
			const ctx = buildSessionProjection(entries);
			expect(ctx.thinkingLevel).toBe("high");
			expect(ctx.messages).toHaveLength(2);
		});

		it("tracks model from assistant message", () => {
			const entries: SessionEntry[] = [msg("1", null, "user", "hello"), msg("2", "1", "assistant", "hi")];
			const ctx = buildSessionProjection(entries);
			expect(ctx.model).toEqual({ provider: "anthropic", modelId: "claude-test" });
		});

		it("tracks model from model change entry", () => {
			const entries: SessionEntry[] = [
				msg("1", null, "user", "hello"),
				modelChange("2", "1", "openai", "gpt-4"),
				msg("3", "2", "assistant", "hi"),
			];
			const ctx = buildSessionProjection(entries);

			expect(ctx.model).toEqual({ provider: "anthropic", modelId: "claude-test" });
		});
	});

	describe("with compaction", () => {
		it("includes summary before kept messages", () => {
			const entries: SessionEntry[] = [
				msg("1", null, "user", "first"),
				msg("2", "1", "assistant", "response1"),
				msg("3", "2", "user", "second"),
				msg("4", "3", "assistant", "response2"),
				compaction("5", "4", "Summary of first two turns", "3"),
				msg("6", "5", "user", "third"),
				msg("7", "6", "assistant", "response3"),
			];
			const ctx = buildSessionProjection(entries);

			expect(ctx.messages).toHaveLength(5);
			expect(ctx.messages[0]).toMatchObject({ summary: expect.stringContaining("Summary of first two turns") });
			expect(ctx.messages[1]).toMatchObject({ content: "second" });
			expect(ctx.messages[2]).toMatchObject({ content: [{ text: "response2" }] });
			expect(ctx.messages[3]).toMatchObject({ content: "third" });
			expect(ctx.messages[4]).toMatchObject({ content: [{ text: "response3" }] });
		});

		it("handles compaction keeping from first message", () => {
			const entries: SessionEntry[] = [
				msg("1", null, "user", "first"),
				msg("2", "1", "assistant", "response"),
				compaction("3", "2", "Empty summary", "1"),
				msg("4", "3", "user", "second"),
			];
			const ctx = buildSessionProjection(entries);

			expect(ctx.messages).toHaveLength(4);
			expect(ctx.messages[0]).toMatchObject({ summary: expect.stringContaining("Empty summary") });
		});

		it("multiple compactions uses latest", () => {
			const entries: SessionEntry[] = [
				msg("1", null, "user", "a"),
				msg("2", "1", "assistant", "b"),
				compaction("3", "2", "First summary", "1"),
				msg("4", "3", "user", "c"),
				msg("5", "4", "assistant", "d"),
				compaction("6", "5", "Second summary", "4"),
				msg("7", "6", "user", "e"),
			];
			const ctx = buildSessionProjection(entries);

			expect(ctx.messages).toHaveLength(4);
			expect(ctx.messages[0]).toMatchObject({ summary: expect.stringContaining("Second summary") });
		});

		it("buildContextEntries returns compaction-aware entries including custom entries", () => {
			const entries: SessionEntry[] = [
				msg("1", null, "user", "first"),
				custom("2", "1", "old-state", { hidden: true }),
				msg("3", "2", "assistant", "response1"),
				custom("4", "3", "kept-card", { title: "Kept" }),
				msg("5", "4", "user", "second"),
				compaction("6", "5", "Summary", "4"),
				custom("7", "6", "after-card", { title: "After" }),
				msg("8", "7", "assistant", "response2"),
			];

			expect(buildContextEntries(entries).map((entry) => entry.id)).toEqual(["6", "4", "5", "7", "8"]);
			const ctx = buildSessionProjection(entries);
			expect(ctx.messages.map((message) => message.role)).toEqual(["compactionSummary", "user", "assistant"]);
		});

		it("keeps settings from the full path after compaction", () => {
			const entries: SessionEntry[] = [
				msg("1", null, "user", "first"),
				thinkingLevel("2", "1", "high"),
				msg("3", "2", "assistant", "response1"),
				msg("4", "3", "user", "second"),
				compaction("5", "4", "Summary", "4"),
			];

			const ctx = buildSessionProjection(entries);
			expect(ctx.thinkingLevel).toBe("high");
			expect(ctx.messages.map((message) => message.role)).toEqual(["compactionSummary", "user"]);
		});

		it("handles more entries after compaction than fit in the call stack", () => {
			const entries: SessionEntry[] = [msg("1", null, "user", "first"), compaction("2", "1", "Summary", "1")];
			let parentId = "2";
			for (let i = 0; i < 200_000; i++) {
				entries.push(custom(`c${i}`, parentId, "bulk"));
				parentId = `c${i}`;
			}
			entries.push(msg("last", parentId, "user", "last"));

			expect(buildContextEntries(entries)).toHaveLength(200_003);
			const ctx = buildSessionProjection(entries);
			expect(ctx.messages.map((message) => message.role)).toEqual(["compactionSummary", "user", "user"]);
		});
	});

	describe("with branches", () => {
		it("follows path to specified leaf", () => {

			const entries: SessionEntry[] = [
				msg("1", null, "user", "start"),
				msg("2", "1", "assistant", "response"),
				msg("3", "2", "user", "branch A"),
				msg("4", "2", "user", "branch B"),
			];

			const manager = SessionManager.inMemory("/workspace", entries);
			manager.branch("3");
			const ctxA = manager.buildSessionProjection();
			expect(ctxA.messages).toHaveLength(3);
			expect(ctxA.messages[2]).toMatchObject({ content: "branch A" });

			manager.branch("4");
			const ctxB = manager.buildSessionProjection();
			expect(ctxB.messages).toHaveLength(3);
			expect(ctxB.messages[2]).toMatchObject({ content: "branch B" });
		});

		it("includes branch summary in path", () => {
			const entries: SessionEntry[] = [
				msg("1", null, "user", "start"),
				msg("2", "1", "assistant", "response"),
				msg("3", "2", "user", "abandoned path"),
				branchSummary("4", "2", "Summary of abandoned work", "3"),
				msg("5", "4", "user", "new direction"),
			];
			const manager = SessionManager.inMemory("/workspace", entries);
			manager.branch("5");
			const ctx = manager.buildSessionProjection();

			expect(ctx.messages).toHaveLength(4);
			expect(ctx.messages[2]).toMatchObject({ summary: expect.stringContaining("Summary of abandoned work") });
			expect(ctx.messages[3]).toMatchObject({ content: "new direction" });
		});

		it("complex tree with multiple branches and compaction", () => {

			const entries: SessionEntry[] = [
				msg("1", null, "user", "start"),
				msg("2", "1", "assistant", "r1"),
				msg("3", "2", "user", "q2"),
				msg("4", "3", "assistant", "r2"),
				compaction("5", "4", "Compacted history", "3"),
				msg("6", "5", "user", "q3"),
				msg("7", "6", "assistant", "r3"),

				msg("8", "3", "user", "wrong path"),
				msg("9", "8", "assistant", "wrong response"),

				branchSummary("10", "3", "Tried wrong approach", "9"),
				msg("11", "10", "user", "better approach"),
			];

			const manager = SessionManager.inMemory("/workspace", entries);
			manager.branch("7");
			const ctxMain = manager.buildSessionProjection();
			expect(ctxMain.messages).toHaveLength(5);
			expect(ctxMain.messages[0]).toMatchObject({ summary: expect.stringContaining("Compacted history") });
			expect(ctxMain.messages[1]).toMatchObject({ content: "q2" });
			expect(ctxMain.messages[2]).toMatchObject({ content: [{ text: "r2" }] });
			expect(ctxMain.messages[3]).toMatchObject({ content: "q3" });
			expect(ctxMain.messages[4]).toMatchObject({ content: [{ text: "r3" }] });

			manager.branch("11");
			const ctxBranch = manager.buildSessionProjection();
			expect(ctxBranch.messages).toHaveLength(5);
			expect(ctxBranch.messages[0]).toMatchObject({ content: "start" });
			expect(ctxBranch.messages[1]).toMatchObject({ content: [{ text: "r1" }] });
			expect(ctxBranch.messages[2]).toMatchObject({ content: "q2" });
			expect(ctxBranch.messages[3]).toMatchObject({ summary: expect.stringContaining("Tried wrong approach") });
			expect(ctxBranch.messages[4]).toMatchObject({ content: "better approach" });
		});
	});

	describe("edge cases", () => {
		it("拒绝不存在的叶节点并保留原分支", () => {
			const manager = SessionManager.inMemory("/workspace", [msg("1", null, "user", "hello"), msg("2", "1", "assistant", "hi")]);
			expect(() => manager.branch("nonexistent")).toThrow("Entry nonexistent not found");
			expect(manager.buildSessionProjection().messages).toHaveLength(2);
		});

		it("handles orphaned entries gracefully", () => {
			const entries: SessionEntry[] = [
				msg("1", null, "user", "hello"),
				msg("2", "missing", "assistant", "orphan"),
			];
			const manager = SessionManager.inMemory("/workspace", entries);
			manager.branch("2");
			const ctx = manager.buildSessionProjection();

			expect(ctx.messages).toHaveLength(1);
		});
	});
});
