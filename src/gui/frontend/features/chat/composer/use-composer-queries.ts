import { useLayoutEffect, useState } from "react";
import type { GuiQueryResults, Query } from "../../../../shared/protocol/queries.ts";
import { trailingFileReference } from "../../../../shared/file-reference.ts";
import type { Send } from "@/connection/connection.ts";
import { LatestRequest, type Remote } from "@/connection/latest-request.ts";

export function useComposerQueries({ draft, connected, send, query }: {
	draft: string; connected: boolean; send: Send; query: Query;
}) {
	const [sync, setSync] = useState<Remote<void>>();
	const [completions, setCompletions] = useState<Remote<GuiQueryResults["complete"]>>();
	const [files, setFiles] = useState<Remote<string[]>>();
	const [fileRequest] = useState(() => new LatestRequest());
	useLayoutEffect(() => {
		setSync(undefined); setCompletions(undefined); setFiles(undefined);
		const sync = new LatestRequest(), completion = new LatestRequest();
		const timer = setTimeout(() => {
			if (!connected) return;
			void sync.run(() => send({ action: "draft", text: draft }), setSync);
			if (/^\/\S+/.test(draft)) void completion.run(() => query({ query: "complete", text: draft }), setCompletions);
		}, 250);
		return () => { clearTimeout(timer); sync.cancel(); completion.cancel(); fileRequest.cancel(); };
	}, [draft, connected, send, query, fileRequest]);
	const requestFiles = () => {
		if (files) return false;
		const match = trailingFileReference.exec(draft);
		if (!match) return false;
		const prefix = match[0].replace(/^@["']?/, "");
		setFiles({ state: "loading" });
		void fileRequest.run(() => query({ query: "files", prefix }), setFiles);
		return true;
	};
	return {
		argumentChoices: completions?.state === "ready" ? completions.value : [],
		fileChoices: files?.state === "ready" ? files.value : [], requestFiles,
		error: [sync, completions, files].flatMap((result) => result?.state === "error" ? [result.message] : []).join("\n"),
	};
}
