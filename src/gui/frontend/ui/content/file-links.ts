import { createContext, type ReactNode } from "react";
import { connections } from "../../../../harness/workspace/remote/connections/registry.ts";
import { remoteLocation } from "../../../../harness/workspace/remote/connections/target.ts";

export const FileLinksContext = createContext<{
	renderImage(path: string, label: string, hint: string): ReactNode;
	resolve(href: string): string | undefined;
	openFile(path: string): void;
} | null>(null);

const drive = /^[a-z]:\//i;
const reservedScheme = /^(?:[a-z]|https?|wss?|ftp|mailto|tel|javascript|data|blob):$/i;

export function fileLinkHref(path: string) {
	const encoded = path.split("/").map(encodeURIComponent).join("/");
	if (path.startsWith("/")) return `file://${encoded}`;
	if (drive.test(path)) return `file:///${encoded.replace("%3A", ":")}`;
	return `./${encoded}`;
}

function linkTarget(href: string, windows: boolean) {
	let target = href.trim();
	if (/^(?:\/\/|\\\\)/.test(target)) return;
	try {
		if (/^file:/i.test(target)) {
			const url = new URL(target);
			if (url.hostname) return;
			target = url.pathname;
			if (windows) target = target.replace(/^\/([a-z]:\/)/i, "$1");
		} else {
			target = target.replace(/[?#].*$/s, "");
			const fileLine = /^[^/\\:]+\.[^/\\:]+:\d+(?::\d+)?$/.test(target);
			const scheme = /^[a-z][a-z\d+.-]*:/i.exec(target)?.[0];
			if (scheme && !fileLine && !(windows && /^[a-z]:[/\\]/i.test(target))) {
				if (reservedScheme.test(scheme) || Object.hasOwn(connections, scheme.slice(0, -1).toLowerCase())) return;
				target = target.slice(scheme.length);
				if (!target.startsWith("/")) return;
			}
		}
		target = decodeURIComponent(target.replace(/:\d+(?::\d+)?$/, ""));
	} catch { return; }
	if (windows) target = target.replaceAll("\\", "/");
	if (!target || target.startsWith("//") || /[\x00-\x1f\x7f]/.test(target)) return;
	return target.replace(/\/{2,}/g, "/");
}

export function fileLinkResolver(cwd: string, homeDirectory: string, documentPath = "") {
	const remote = remoteLocation(cwd);
	const root = remote?.path ?? cwd;
	const windows = /^[a-z]:[/\\]/i.test(root);
	const slash = (path: string) => windows ? path.replaceAll("\\", "/") : path;
	const base = slash(root).replace(/\/+$/, "") + "/";
	const baseUrl = new URL(fileLinkHref(slash(documentPath)), fileLinkHref(base));
	const prefix = windows ? base.toLowerCase() : base;
	return (href: string) => {
		let target = linkTarget(href, windows);
		if (!target) return;
		if (!remote && target.startsWith("~/")) target = slash(homeDirectory).replace(/\/$/, "") + target.slice(1);
		if (windows && target.startsWith("/")) target = base.slice(0, 2) + target;

		// 文件 URL 折叠点段时保留盘符根。宿主判断实际文件归属。
		const url = new URL(fileLinkHref(target), baseUrl);
		const absolute = decodeURIComponent(url.pathname.slice(windows ? 1 : 0));
		const key = windows ? absolute.toLowerCase() : absolute;
		if (key === prefix.slice(0, -1) || absolute.endsWith("/")) return;
		if (key.startsWith(prefix)) return absolute.slice(base.length);
		if (!remote) return absolute;
	};
}
