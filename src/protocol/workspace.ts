export interface WorkspaceEntry {
	path: string;
	name: string;
	kind: "directory" | "file" | "symlink";
}
export type GitStatus = "M" | "A" | "D" | "R" | "C" | "U" | "?";
export interface GitChange {
	path: string;
	status: GitStatus;
	staged?: "only" | "partial";
	originalPath?: string;
}
export interface WorkspaceGit {
	branch: string;
	changes: GitChange[];
	ignored: string[];
}
type FileMedia = { mime: string; size: number } & ({ kind: "image" } | { kind: "pdf" });
export interface Preview<MediaRef> {
	path: string;
	content:
		| { kind: "text"; text: string }
		| (FileMedia & MediaRef)
		| { kind: "unavailable"; reason: string }
		| { kind: "deleted" };
	diffs: { title: string; text: string }[];
	diffError?: string;
}
export interface FileResourceRef { clientId: string; token: string }
export type FilePreview = Preview<FileResourceRef>;

export function canReferenceFile(path: string): boolean {
	return !/[\r\n]/.test(path) && !(path.includes('"') && path.includes("'"));
}
