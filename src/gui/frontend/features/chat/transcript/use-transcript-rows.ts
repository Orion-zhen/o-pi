import { useMemo } from "react";
import { prepareTranscript } from "../../../../../client/chat/replies.ts";
import type { TranscriptSource } from "../../../../../client/chat/items.ts";

export function useTranscriptRows(source: TranscriptSource, pruned: ReadonlySet<string>) {
	const { messages, models, streamingMessage, liveTools, streaming, pausing, canResume, retrying, compacting } = source;
	const project = useMemo(() => prepareTranscript(messages, models, pruned), [messages, models, pruned]);
	return useMemo(() => project({ streamingMessage, liveTools, streaming, pausing, canResume, retrying, compacting }),
		[project, streamingMessage, liveTools, streaming, pausing, canResume, retrying, compacting]);
}
