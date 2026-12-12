import { existsSync, readFileSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import type { ImageContent } from "@earendil-works/pi-ai";
import { availableRemoteProtocols } from "../remote-workspaces/connections/registry.ts";
import { formatRemoteLocation } from "../remote-workspaces/connections/target.ts";
import type { RemoteWorkspace } from "../remote-workspaces/workspace.ts";
import { isRemoteHistoryDir } from "./workspace.ts";
import { isRemoteSessionCwd } from "../remote-workspaces/session-state/cwd.ts";
import { SessionManager } from "../session/manager.ts";
import { readSessionHeaderForDiscovery, sessionCwdMatches } from "../session/jsonl.ts";
import { resolvePath } from "../session/paths.ts";
import { detectSupportedImageMimeType } from "../media/mime.ts";
import { escapeXml } from "../system-prompt/render.ts";
import { startApplication } from "./application.ts";
import { openWorkspaceSession } from "./open-session.ts";
import type { Args } from "./args.ts";
import type { SessionUI } from "./session/tool-context.ts";
import { SessionApprovalStore } from "../approval/rules/store.ts";

export type Runtime = Awaited<ReturnType<typeof openWorkspaceSession>>;
export type CliDisplay = {
	ui: SessionUI;
	approval: Extract<Parameters<typeof openWorkspaceSession>[1]["presentation"], { store: SessionApprovalStore }>["approval"];
	presentation?: import("./session/bindings.ts").SessionPresentation;
	run(runtime: Runtime, messages: string[], images: ImageContent[], remote?: RemoteWorkspace): Promise<SessionManager | undefined>;
};

export async function chooseSession(manager: SessionManager, ui: SessionUI) {
	const dir = manager.getSessionDir();
	if (!dir || !existsSync(dir)) return;
	const files = new Map<string, string>();
	for (const name of (await readdir(dir)).sort().reverse()) {
		if (!name.endsWith(".jsonl")) continue;
		const file = join(dir, name);
		const header = readSessionHeaderForDiscovery(file);
		if (header && sessionCwdMatches(header.cwd, manager.getCwd())) {
			const title = SessionManager.open(file, dir).getSessionName();
			files.set([title, header.timestamp, header.id].filter(Boolean).join("  "), file);
		}
	}
	const selected = files.size ? await ui.select("Resume session", [...files.keys()]) : undefined;
	if (selected) return files.get(selected);
}

export async function resumeSession(file: string, cwd: string, dir: string | undefined, remote: boolean, ui: SessionUI) {
	const opened = SessionManager.open(file, dir);
	if (remote) {
		if (!isRemoteSessionCwd(opened.getCwd(), cwd)) throw new Error("Session belongs to another workspace. Use --fork to start a branch here.");
		return opened;
	}
	if (isRemoteHistoryDir(opened.getCwd())) throw new Error("Open this session with its remote workspace.");
	if (existsSync(opened.getCwd())) return opened;
	const resume = "Continue in " + cwd + " (asks again next time)";
	const fork = "Fork into " + cwd + " (new session ID, original kept)";
	const choice = await ui.select("Missing session directory: " + opened.getCwd(), [resume, fork, "Cancel"]);
	if (choice === resume) return SessionManager.open(file, dir, cwd);
	if (choice === fork) return SessionManager.forkFrom(file, cwd, dir);
	if (choice === undefined && ui === printDisplay.ui) throw new Error("Missing session directory: " + opened.getCwd() + ". Use --fork to continue here.");
}

async function resolveSession(manager: SessionManager, options: Args, ui: SessionUI, remote: boolean) {
	const cwd = manager.getCwd();
	const dir = remote ? cwd : options.sessionDir && resolvePath(options.sessionDir);
	const id = options.sessionId;
	const target = id ? { id } : {};
	if (options.noSession) return SessionManager.inMemory(cwd, target);
	if (options.continue) return SessionManager.continueRecent(cwd, dir);
	if (id) {
		const existing = SessionManager.findById(cwd, id, dir);
		if (existing) {
			if (options.fork) throw new Error("Session ID already exists: " + id);
			return SessionManager.open(existing, dir);
		}
	}
	if ((dir && !remote) || id) manager = SessionManager.create(cwd, dir, target);
	const ref = options.fork ?? options.session ?? (options.resume ? await chooseSession(manager, ui) : undefined);
	if (!ref) return options.resume ? undefined : manager;
	const file = /[/\\]|\.jsonl$/u.test(ref) ? resolvePath(ref) : SessionManager.findById(cwd, ref, dir);
	if (!file) throw new Error(`Session not found: ${ref}`);
	if (options.fork) return SessionManager.forkFrom(file, cwd, dir, target);
	if (!existsSync(file)) return SessionManager.open(file, dir, cwd);
	return resumeSession(file, cwd, dir, remote, ui);
}

function promptValue(value: string) {
	const file = resolvePath(value);
	return existsSync(file) ? readFileSync(file, "utf8") : value;
}

async function inputs(args: Args, remote?: RemoteWorkspace) {
	const images: ImageContent[] = [];
	const messages = [...args.messages];
	const parts: string[] = [];
	for (const input of args.fileArgs) {
		const { path, bytes } = remote ? await remote.readAttachment(input) : { path: resolvePath(input), bytes: await readFile(resolvePath(input)) };
		const mimeType = detectSupportedImageMimeType(bytes);
		if (mimeType) images.push({ type: "image", data: Buffer.from(bytes).toString("base64"), mimeType });
		parts.push(`<file name="${escapeXml(path)}">\n${mimeType ? "" : new TextDecoder("utf8", { fatal: true }).decode(bytes)}\n</file>`);
	}
	if (!process.stdin.isTTY) {
		const piped = await text(process.stdin);
		if (piped.trim()) parts.unshift(piped);
	}
	if (parts.length) messages.unshift([...parts, messages.shift()].join("\n"));
	return { messages, images };
}

export async function runCli(args: Args, display: CliDisplay, signal: AbortSignal) {
	const { ui } = display;
	if ([args.noSession, args.session, args.continue, args.resume, args.fork].filter(Boolean).length > 1 ||
		(args.sessionId && (args.session || args.resume || args.continue))) throw new Error("Conflicting session options");
	if (args.ssh && args.wsl) throw new Error("Choose one remote workspace: --ssh or --wsl.");
	const protocol = availableRemoteProtocols(process.platform).find(p => args[p.name]);
	const target = args.ssh ?? args.wsl;
	if (target && !protocol) throw new Error("Unsupported remote workspace");
	const cwd = protocol && target ? formatRemoteLocation(protocol.parseCli(target)) : process.cwd();
	const trust = new Map<string, boolean>();
	if (args.appendSystemPrompt) args.appendSystemPrompt = args.appendSystemPrompt.map(promptValue);
	const profilePrompt = args.systemPrompt && promptValue(args.systemPrompt);
	await startApplication({ cwd }, signal, async (initial, takeRemote) => {
		const remote = takeRemote?.();
		try {
			let manager = args.export ? SessionManager.open(args.export) : await resolveSession(initial, args, ui, !!remote);
			let first = true;
			while (manager) {
				if (args.projectTrustOverride !== undefined || args.export || args.listModels) trust.set(manager.getCwd(), args.projectTrustOverride ?? false);
				const sessionSignal = new AbortController();
				const lifetime = AbortSignal.any([signal, sessionSignal.signal]);
				const model = args.provider && args.model && !args.model.startsWith(args.provider + "/") ? args.provider + "/" + args.model : args.model;
				const runtime = await openWorkspaceSession(manager, {
					signal: lifetime, trust, remote, startup: args, ...(profilePrompt !== undefined && { profilePrompt }),
					selection: { model, ...(args.provider && { provider: args.provider }), ...(args.thinking && { thinkingLevel: args.thinking }) },
					selectTrust: (title, items) => ui.select(title, items, { signal: lifetime }),
					cachedScope: args.models, event: { type: "session_start", reason: first ? "startup" : manager.getEntries().length ? "resume" : "new" },
					title: {}, onModels: (_, error) => { if (error) ui.notify(error, "error"); },
					mcp: { ui, changed() {}, openUrl: url => ui.notify(url), openConfig: () => { void runtime.session.mcp.current?.command(""); } },
					presentation: { ui, approval: display.approval, store: new SessionApprovalStore(), observeSubagent() { return { event() {}, close() {} }; } },
					...(display.presentation && { sessionPresentation: display.presentation }),
				});
				const { session } = runtime;
				const abort = () => { void session.abort(); };
				signal.addEventListener("abort", abort);
				try {
					if (args.export) {
						const out = args.messages[0] ?? args.export.replace(/\.jsonl$/u, "") + ".html";
						await writeFile(out, await session.exportToHtml());
						console.log("Exported to: " + out);
						return;
					}
					if (args.listModels) {
						for (const item of session.modelRuntime.getAvailableSnapshot()) {
							const label = item.provider + "/" + item.id;
							if (args.listModels === true || label.toLowerCase().includes(args.listModels.toLowerCase())) console.log(label);
						}
						return;
					}
					for (const { message, type } of runtime.diagnostics) ui.notify(message, type);
					await session.start();
					if (args.verbose) ui.notify(`Workspace: ${runtime.workspace.site.cwd({ cwd: session.cwd })}\nSession: ${session.sessionFile ?? session.sessionId}\nTools: ${session.selection.snapshot().modelTools.join(", ")}`);
					const { messages, images } = first ? await inputs(args, remote) : { messages: [], images: [] };
					if (args.name && first) {
						session.setSessionName(args.name);
						if (args.print && !messages.length) return;
					}
					if (args.thinking) session.setThinkingLevel(args.thinking, { persist: false });
					manager = await display.run(runtime, messages, images, remote);
					first = false;
				} finally {
					signal.removeEventListener("abort", abort);
					sessionSignal.abort();
					await runtime.dispose();
				}
			}
		} finally { await remote?.dispose(); }
	});
}

export const printDisplay: CliDisplay = {
	ui: { async input() { return undefined; }, async select() { return undefined; }, notify(message) { console.error(message); } },
	approval: undefined,
	async run({ session }, messages, images) {
		if (!messages.length) throw new Error("No input provided");
		for (const [index, message] of messages.entries()) {
			await session.prompt(message, { images: index === 0 ? images : [] });
			await session.waitForIdle();
		}
		const last = session.findLastAssistantMessage();
		if (last?.stopReason === "error" || last?.stopReason === "aborted") throw new Error(last.errorMessage ?? last.stopReason);
		if (last?.stopReason === "length") throw new Error("Response truncated (length limit)");
		const reply = session.getLastAssistantText();
		if (reply) console.log(reply);
		return undefined;
	},
};
