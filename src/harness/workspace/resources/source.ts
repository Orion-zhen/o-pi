export interface SourceInfo {
	path: string;
	scope: "project" | "user" | "temporary";
	remote?: true;
}

export interface ResourceDiagnostic {
	type: "warning";
	path: string;
	message: string;
}

export function resourceSource(path: string, scope: SourceInfo["scope"], remote = false) {
	return `${remote ? "远端项目" : scope === "user" ? "个人" : "项目"} · ${path}`;
}

export function fileSource({ path, scope, remote }: SourceInfo) {
	return resourceSource(path, scope, remote);
}
