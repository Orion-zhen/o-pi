import { requestPath } from "./android.ts";

export interface DirectoryPicker {
	rootLabel?: string;
	chooseDirectory(): Promise<string | null>;
}

export function directoryPicker(): DirectoryPicker | undefined {
	const bridge = window.opiAndroid;
	if (!bridge) return window.opi;
	return { rootLabel: "手机存储", chooseDirectory: () => requestPath(bridge, { kind: "directory" }) };
}
