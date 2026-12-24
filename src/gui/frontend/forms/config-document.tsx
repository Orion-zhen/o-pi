import { useCallback, type ComponentType, type ReactNode } from "react";
import type { ClientQueryResults, GlobalQuery, Query } from "../../../protocol/queries.ts";
import type { ConfigCommand } from "@/connection/connection.ts";
import { Fade } from "@/ui/motion/animated.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { useRemote } from "@/connection/use-remote.ts";
import { Button } from "@/ui/controls/button.tsx";
import { SettingsSection } from "./settings-controls.tsx";

export type ConfigProps = { send: ConfigCommand; disabled: boolean };
export type EditorProps<K extends GlobalQuery["query"], P extends ConfigProps = ConfigProps> = { initial: ClientQueryResults[K]; settings: P };

export function configPage<Q extends GlobalQuery, P extends ConfigProps>(title: string, request: Q, Editor: ComponentType<EditorProps<Q["query"], P>>) {
	return function ConfigPage(props: P & { query: Query<GlobalQuery> }) {
		const { query } = props;
		const load = useCallback(() => query(request), [query]);
		return <ConfigDocument title={title} load={load}>{initial => <Editor settings={props} initial={initial} />}</ConfigDocument>;
	};
}

export function ConfigDocument<D>({ title, load, children }: { title: string; load: () => Promise<D>; children: (document: D) => ReactNode }) {
	const { result, refresh } = useRemote(load);
	if (result.state === "ready") return <Fade>{children(result.value)}</Fade>;
	return <SettingsSection title={title}>
		<Feedback compact message={result.state === "loading" ? "读取中…" : result.message} tone={result.state === "error" ? "error" : "info"}>
			{result.state === "error" && <Button variant="ghost" onClick={() => void refresh()}>重试</Button>}
		</Feedback>
	</SettingsSection>;
}
