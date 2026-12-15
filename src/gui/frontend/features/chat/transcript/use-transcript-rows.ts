import { useMemo } from "react";
import { prepareTranscript } from "../../../../../client/chat/replies.ts";
import type { TranscriptSource } from "../../../../../client/chat/items.ts";

export function useTranscriptRows(source: TranscriptSource) {
	const { messages, models, streamingMessage, liveTools, streaming, pausing, canResume, retrying, compacting } = source;
	const project = useMemo(() => prepareTranscript(messages, models), [messages, models]);
	return useMemo(() => project({ streamingMessage, liveTools, streaming, pausing, canResume, retrying, compacting }),
		[project, streamingMessage, liveTools, streaming, pausing, canResume, retrying, compacting]);
}
