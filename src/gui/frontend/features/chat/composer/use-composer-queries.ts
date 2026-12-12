import { useLayoutEffect, useState } from "react";
import type { ClientQueryResults, Query } from "../../../../../harness/runtime/presentation/protocol/queries.ts";
import { trailingFileReference } from "../../../../../harness/runtime/presentation/file-reference.ts";
import { LatestRequest, type Remote } from "@/connection/latest-request.ts";

export function useComposerQueries({ draft, connected, query }: {
	draft: string; connected: boolean; query: Query;
}) {
	const [completions, setCompletions] = useState<Remote<ClientQueryResults["complete"]>>();
	const [files, setFiles] = useState<Remote<string[]>>();
	const [fileRequest] = useState(() => new LatestRequest());
	useLayoutEffect(() => {
		setFiles(undefined);
		return () => fileRequest.cancel();
	}, [draft, connected, query, fileRequest]);
	useLayoutEffect(() => {
		setCompletions(undefined);
		if (!connected || !/^\/\S+/.test(draft)) return;
		const completion = new LatestRequest();
		const timer = setTimeout(() => {
			void completion.run(() => query({ query: "complete", text: draft }), setCompletions);
		}, 250);
		return () => { clearTimeout(timer); completion.cancel(); };
	}, [draft, connected, query]);
	const requestFiles = () => {
		if (!connected || files) return false;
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
		error: [completions, files].flatMap((result) => result?.state === "error" ? [result.message] : []).join("\n"),
	};
}
