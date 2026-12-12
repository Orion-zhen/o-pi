import { existsSync } from "node:fs";
import { join } from "node:path";
import { CombinedAutocompleteProvider, type SlashCommand, Container, Loader, setKeybindings, Text } from "@earendil-works/pi-tui";
import type { Args } from "../harness/runtime/args.ts";
import type { CliDisplay } from "../harness/runtime/cli.ts";
import { completeCommand, listCommands, sessionCommandSource } from "../harness/runtime/commands.ts";
import { getAgentDir, resolvePath } from "../harness/session/paths.ts";
import type { SessionManager } from "../harness/session/manager.ts";
import { remoteCliArgs } from "../harness/remote-workspaces/connections/target.ts";
import { readSettings } from "../harness/runtime/settings-file.ts";
import { CONFIG_DEFINITIONS, loadMergedConfig } from "../harness/config/loader.ts";
import { UsageService } from "../harness/usage/service.ts";
import { renderUsage } from "../harness/usage/presentation/render.ts";
import { KeybindingsManager } from "./editor/keybindings.ts";
import { installInput } from "./editor/remote-input.ts";
import { editInExternalEditor } from "./editor/external.ts";
import { getTerminalTheme, resolveThemeSetting, setTerminalColors, setTerminalColorScheme, initTheme, loadThemeFromPath, onThemeChange, setRegisteredThemes, setThemeJsonValidator, stopThemeWatcher, theme } from "./theme/theme.ts";
import { validateThemeJson } from "./theme/theme-schema.ts";
import { createInteractiveTui } from "./tui-renderer.ts";
import { createChatViewport } from "./chat-viewport.ts";
import { TerminalDialogs } from "./dialogs.ts";
import { terminalNotifications } from "./notification.ts";
import { terminalCommands } from "./commands.ts";
import { openApprovalDialog } from "./views/approval/dialog.ts";
import { openScrollViewer } from "./components/scroll-viewer.ts";
import { Transcript } from "./chat/transcript.ts";
import { MathInitialization } from "./chat/math/initialization.ts";
import { TuiSession } from "./shell/session.ts";
import { resumeHint } from "./shell/remote-resume.ts";
import { workingIndicatorOptions } from "./shell/chrome.ts";
import type { TuiConfig } from "./types.ts";

export function createTerminal(args: Args, controller: AbortController): CliDisplay & { stop(): void } {
	const { signal } = controller;
	const settings = readSettings(join(getAgentDir(), "settings.json"));
	const keys = KeybindingsManager.create();
	setKeybindings(keys);
	setThemeJsonValidator(validateThemeJson);
	let themeSetting = args.useTheme ?? settings.theme;
	initTheme(resolveThemeSetting(themeSetting, getTerminalTheme()));
	let paste: (() => void) | undefined;
	const tui = createInteractiveTui({
		tuiMode: args.tuiMode ?? settings.tuiMode ?? "regular", logDirectory: getAgentDir(),
		showHardwareCursor: settings.showHardwareCursor ?? process.env.PI_HARDWARE_CURSOR === "1",
		fullscreenCopyOnSelect: settings.fullscreenCopyOnSelect ?? true,
		fullscreenWheelScrollLines: settings.fullscreenWheelScrollLines ?? "auto",
		onRightClickPaste: () => paste?.(),
	});
	const document = new Container(), pending = new Container(), status = new Container(), editorBox = new Container(), footer = new Container();
	if (tui.mode === "fullscreen") tui.setLayoutRoot(createChatViewport({ document, pendingMessages: pending, status, editor: editorBox, footer }).root);
	else for (const component of [document, pending, status, editorBox, footer]) tui.addChild(component);
	onThemeChange(() => { tui.invalidate(); tui.requestRender(true); });
	let shell: TuiSession | undefined;
	let hint: string | undefined;
	const ui = new TerminalDialogs(tui, keys, signal, (message, level) => {
		document.addChild(new Text(theme.fg(level === "error" ? "error" : level === "warning" ? "warning" : "muted", message), 1, 0));
		tui.requestRender();
	}, waiting => {
		if (shell?.status !== "ready") shell?.refresh(waiting ? "waiting" : "running");
	});
	// 信任对话框有自己的焦点，只有编辑器挂载前输入的按键需要暂存。
	const startup: string[] = [];
	const buffer = { render: () => [], invalidate() {}, handleInput(data: string) { startup.push(data); } };
	tui.setFocus(buffer);
	tui.start();
	let stopped = false;
	const refreshColors = () => {
		const apply = (colors: import("@earendil-works/pi-tui").TerminalColors) => {
			if (stopped) return;
			setTerminalColors(colors);
			initTheme(resolveThemeSetting(themeSetting, getTerminalTheme()), true);
			tui.invalidate();
			tui.requestRender(true);
		};
		void tui.queryTerminalColors({ timeoutMs: 100, onLateReply: apply }).then(apply, () => apply({}));
	};
	const unbindColors = tui.onTerminalColorSchemeChange(scheme => { setTerminalColorScheme(scheme); refreshColors(); });
	tui.setTerminalColorSchemeNotifications(true);
	refreshColors();
	const notifications = terminalNotifications(tui);
	return {
		ui,
		approval: { mode: "tui", show: (_, ...params) => openApprovalDialog(ui, ...params) },
		presentation: {
			usageService: new UsageService(), attention: notifications.attention,
			usage: result => openScrollViewer(ui, { bodyRowsRatio: 0.72, fillBody: false, overlayOptions: { anchor: "center", width: "90%", minWidth: 110, margin: 1 } },
				(width, colors) => renderUsage(result, width, { formatProviderHeading: title => colors.fg("accent", colors.bold(title)) })),
		},
		async run(runtime, messages, images, remote) {
			const { session: s } = runtime;
			const config = await loadMergedConfig<TuiConfig>(CONFIG_DEFINITIONS.tui);
			const loadTheme = () => {
				const options = s.settingsManager.getSettings();
				const paths = [...args.themes ?? [], ...args.noThemes ? [] : options.themes ?? []];
				setRegisteredThemes(paths.map(path => loadThemeFromPath(resolvePath(path))));
				themeSetting = args.useTheme ?? options.theme;
				initTheme(resolveThemeSetting(themeSetting, getTerminalTheme()), true);
			};
			loadTheme();
			const chrome = shell = new TuiSession(tui, ui, runtime, config, remote);
			const editor = await chrome.start(keys);
			const transcript = new Transcript(tui, s, !remote);
			document.addChild({ render: width => chrome.header(width), invalidate() {} });
			document.addChild(transcript);
			footer.addChild({ render: width => chrome.footer(width), invalidate() {} });
			editorBox.addChild(editor);
			const spinner = config.enabled ? workingIndicatorOptions(config, theme) : undefined;
			const loader = new Loader(tui, text => theme.fg("accent", text), text => theme.fg("muted", text), "Working...", spinner);
			const math = new MathInitialization({ ui, isIdle: () => s.isIdle, hasPendingMessages: () => !!s.input.pendingMessageCount }, config.math, () => {
				tui.invalidate();
				tui.requestRender(true);
			});
			const bindingError = keys.getLoadError();
			if (bindingError) ui.notify(bindingError, "warning");
			const error = (e: unknown) => { if (!signal.aborted) ui.notify(e instanceof Error ? e.message : String(e), "error"); };
			const commands: SlashCommand[] = [];
			const completion = new CombinedAutocompleteProvider(commands, s.cwd);
			const updateCommands = () => {
				const source = sessionCommandSource(runtime);
				commands.splice(0, commands.length, ...listCommands(source).map(c => ({ ...c, getArgumentCompletions: (prefix: string) => completeCommand(source, "/" + c.name + " " + prefix) })));
			};
			updateCommands();
			const attachments = installInput(editor, ui, completion, remote);
			paste = editor.onPasteImage;
			const { promise: done, resolve: finish } = Promise.withResolvers<SessionManager | undefined>();
			const exit = () => finish(undefined);
			const command = terminalCommands(runtime, ui, signal, finish, text => { transcript.replay(); editor.setText(text); },
				() => { keys.reload(); loadTheme(); updateCommands(); transcript.replay(); }, remote);
			const off = s.subscribe(event => {
				transcript.event(event);
				switch (event.type) {
					case "agent_start":
						math.cancel(); chrome.leaveHome(); chrome.refresh("running");
						status.addChild(loader); loader.start(); break;
					case "agent_settled":
						loader.stop(); status.clear(); chrome.refresh("ready"); void chrome.refreshBranch(); math.schedule(); break;
					case "queue_update":
						pending.clear();
						for (const text of [...event.steering, ...event.followUp]) pending.addChild(new Text(theme.fg("muted", "Queued: " + text), 1, 0));
						break;
					case "turn_end": case "session_info_changed": case "thinking_level_changed": chrome.refresh(); break;
					case "auto_retry_start": ui.notify("Retry " + event.attempt + ": " + event.errorMessage, "warning"); break;
					case "compaction_start": ui.notify("Compacting…"); break;
					case "compaction_end": if (event.errorMessage) ui.notify(event.errorMessage, "error"); break;
				}
				tui.requestRender();
			});
			async function submit(text: string, followUp = false, initial = false) {
				if (!text.trim()) return;
				chrome.leaveHome();
				if (!initial) editor.addToHistory(text);
				const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
				if (match && await command(match[1] ?? "", match[2]?.trim() ?? "") !== false) {
					if (match[1] === "theme" || match[1] === "settings") themeSetting = s.settingsManager.getSettings().theme;
					chrome.refresh();
					return;
				}
				if (text.startsWith("!")) {
					const bash = new Text("", 1, 1);
					document.addChild(bash);
					let output = text + "\n";
					await s.bash.executeBash(text.replace(/^!!?/, ""), delta => { output += delta; bash.setText(output); tui.requestRender(); }, { excludeFromContext: text.startsWith("!!") });
					await chrome.refreshBranch();
					return;
				}
				const input = attachments.input({ source: "interactive", text });
				await s.prompt(input?.text ?? text, { images: input?.images ?? (initial ? images : []), streamingBehavior: followUp ? "followUp" : "steer" });
			}
			editor.onSubmit = text => { void submit(text).catch(error); };
			editor.onCtrlD = exit;
			editor.onEscape = () => { s.bash.abortBash(); s.mcp.current?.cancelLogin(); void s.abort(); };
			let cleared = 0;
			editor.onAction("app.clear", () => {
				if (!editor.getText() && Date.now() - cleared < 500) return exit();
				cleared = Date.now(); editor.setText("");
			});
			if (process.platform !== "win32") editor.onAction("app.suspend", () => {
				tui.stop();
				process.once("SIGCONT", () => { if (!stopped) { tui.start(); refreshColors(); } });
				process.kill(process.pid, "SIGSTOP");
			});
			editor.onAction("app.message.followUp", () => { const text = editor.getExpandedText(); editor.setText(""); void submit(text, true).catch(error); });
			editor.onAction("app.message.dequeue", () => {
				const { steering, followUp } = s.input.clearQueue();
				editor.setText([...steering, ...followUp, editor.getExpandedText()].filter(Boolean).join("\n"));
			});
			editor.onAction("app.tools.expand", () => transcript.toggleTools());
			editor.onAction("app.thinking.toggle", () => transcript.toggleThinking());
			editor.onAction("app.thinking.cycle", () => {
				const levels = s.getAvailableThinkingLevels();
				const level = levels[(levels.indexOf(s.thinkingLevel) + 1) % levels.length];
				if (level) s.setThinkingLevel(level, { persist: false });
			});
			editor.onAction("app.thinking.save", () => s.setThinkingLevel(s.thinkingLevel));
			async function cycle(step: number) {
				const pool = s.scopedModels.length ? s.scopedModels : s.modelRuntime.getAvailableSnapshot().map(model => ({ model, thinkingLevel: undefined }));
				const current = pool.findIndex(({ model }) => model.id === s.model?.id && model.provider === s.model.provider);
				const next = pool[(current + step + pool.length) % pool.length];
				if (!next) return;
				await s.setModel(next.model, { persist: false });
				if (next.thinkingLevel) s.setThinkingLevel(next.thinkingLevel, { persist: false });
				chrome.refresh();
			}
			editor.onAction("app.model.cycleForward", () => { void cycle(1).catch(error); });
			editor.onAction("app.model.cycleBackward", () => { void cycle(-1).catch(error); });
			for (const [action, name] of [["app.model.select", "model"], ["app.message.copy", "copy"], ["app.session.new", "new"], ["app.session.resume", "resume"],
				["app.session.tree", "tree"], ["app.session.fork", "fork"]] as const) editor.onAction(action, () => { void command(name, "").then(() => chrome.refresh()).catch(error); });
			editor.onAction("app.editor.external", () => {
				const command = process.env.VISUAL ?? process.env.EDITOR;
				if (!command) return ui.notify("Set VISUAL or EDITOR first", "warning");
				tui.stop();
				void editInExternalEditor({ command, content: editor.getExpandedText(), signal }).then(result => {
					if (signal.aborted) return;
					if (result.status === "complete") editor.setText(result.content);
					else ui.notify(result.message, "error");
				}).finally(() => { if (!signal.aborted) tui.start(); });
			});
			tui.setFocus(editor);
			chrome.redraw();
			math.schedule();
			signal.addEventListener("abort", exit);
			try {
				signal.throwIfAborted();
				void (async () => {
					for (const [i, message] of messages.entries()) {
						if (signal.aborted) break;
						await submit(message, false, i === 0);
					}
				})().catch(error);
				for (const data of startup.splice(0)) editor.handleInput(data);
				const next = await done;
				if (!next && s.sessionFile && existsSync(s.sessionFile)) hint = resumeHint(remote ? remoteCliArgs(remote.target) : [], s.sessionFile, args.resumeFlags);
				return next;
			} finally {
				signal.removeEventListener("abort", exit);
				tui.setFocus(buffer);
				paste = undefined;
				off(); loader.stop(); attachments.dispose(); math.dispose(); s.bash.abortBash();
				for (const c of [document, pending, status, editorBox, footer]) c.clear();
				shell = undefined;
				await chrome.dispose();
			}
		},
		stop() {
			stopped = true;
			unbindColors();
			tui.setTerminalColorSchemeNotifications(false);
			onThemeChange(undefined);
			notifications.stop();
			stopThemeWatcher();
			tui.stop();
			if (hint) console.log("\n" + hint);
		},
	};
}
