import type { ClientAction } from "../../../../harness/runtime/presentation/protocol/actions.ts";
import type { ClientEvent } from "../../../../harness/runtime/presentation/protocol/events.ts";
import { DisclosureMemory } from "@/ui/disclosure-memory.ts";
import { editDraft } from "../../../../harness/runtime/presentation/draft.ts";

export type ImageAttachment = Readonly<Extract<ClientAction, { action: "prompt" }>["images"][number] & { id: number }>;
export type TextAttachment = Readonly<Extract<ClientAction, { action: "prompt" }>["files"][number] & { id: number; size: number }>;
export interface Draft {
	readonly text: string;
	readonly images: readonly ImageAttachment[];
	readonly files: readonly TextAttachment[];
	readonly behavior: "steer" | "followUp";
}
export interface SessionViewState {
	id: string;
	path: string;
	draft: Draft;
	disclosures: DisclosureMemory;
	listeners: Set<() => void>;
	position: { top: number; follow: boolean } | undefined;
}

/** 只有显式打开创建记录。异步回调只能更新仍属于本次打开的记录。 */
export class SessionViews {
	private records = new Map<string, SessionViewState>();
	subscribe(record: SessionViewState, listener: () => void): () => void {
		record.listeners.add(listener);
		return () => { record.listeners.delete(listener); };
	}
	open(session: { id: string; path: string }, draftFrom?: string): SessionViewState {
		let record = this.records.get(session.id);
		if (!record) {
			record = {
				id: session.id, path: session.path, draft: { text: "", images: [], files: [], behavior: "steer" },
				disclosures: new DisclosureMemory(), position: undefined, listeners: new Set(),
			};
			this.records.set(session.id, record);
		}
		const previous = draftFrom ? this.records.get(draftFrom) : undefined;
		if (previous) record.draft = previous.draft;
		record.path = session.path;
		return record;
	}
	get(id: string): SessionViewState | undefined { return this.records.get(id); }
	writeText(id: string, text: string, mode: "replace" | "prepend" = "replace"): void {
		const record = this.records.get(id);
		if (record) this.update(record, draft => ({ text: editDraft(draft.text, text, mode) }));
	}
	appendReference(record: SessionViewState, reference: string): void {
		this.update(record, ({ text }) => ({ text: `${text}${text && !/\s$/.test(text) ? " " : ""}${reference}` }));
	}
	update(record: SessionViewState, change: (draft: Draft) => Partial<Draft>): void {
		if (this.records.get(record.id) !== record) return;
		record.draft = { ...record.draft, ...change(record.draft) };
		for (const listener of record.listeners) listener();
	}
	remove(event: Extract<ClientEvent, { type: "sessionsDeleted" }>): string[] {
		const ids = new Set(event.ids);
		const paths = new Set(event.paths);
		for (const record of this.records.values()) {
			if (ids.has(record.id) || paths.has(record.path)) {
				ids.add(record.id);
				this.records.delete(record.id);
			}
		}
		return [...ids];
	}
}
