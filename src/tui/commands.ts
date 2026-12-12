import { copyFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chooseSession, resumeSession, type Runtime } from "../harness/runtime/cli.ts";
import { listCommands, sessionCommandSource, sessionStats } from "../harness/runtime/commands.ts";
import { resolveModelScope } from "../harness/model-services/scope.ts";
import { SessionManager } from "../harness/session/manager.ts";
import type { RemoteWorkspace } from "../harness/remote-workspaces/workspace.ts";
import { createLiveTelemetryReport } from "../harness/telemetry/report/live.ts";
import { getAvailableThemes, setTheme } from "./theme/theme.ts";
import { APP_KEYBINDINGS, type AppKeybinding } from "./editor/keybindings.ts";
import { keyDisplayText } from "./components/keybinding-hints.ts";
import { copyToClipboard } from "./utils/clipboard.ts";
import { openScrollViewer } from "./components/scroll-viewer.ts";
import { openToolSelector } from "./views/tool-defaults/tool-selector.ts";
import { SystemPromptViewer } from "./views/system-prompt/viewer.ts";
import { renderStats } from "./views/stats/render-stats.ts";
import { renderLiveTelemetry } from "./views/telemetry-report/render-live.ts";
import { PasswordDialog } from "./views/approval/sudo-password.ts";
import type { DialogUI } from "./render.ts";

const report = { bodyRowsRatio: 0.8, fillBody: true, overlayOptions: { width: "90%", minWidth: 80 } } as const;

async function login(runtime: Runtime, ui: DialogUI, id: string, logout: boolean, signal: AbortSignal) {
	const { modelRuntime: models, settingsManager } = runtime.session;
	const provider = id || await ui.select(logout ? "Logout" : "Login", models.getProviders()
		.filter(p => logout ? models.hasConfiguredAuth(p.id) : p.auth.oauth || p.auth.apiKey?.login).map(p => p.id));
	if (!provider) return;
	if (logout) return models.logout(provider, { signal });
	const auth = models.getProvider(provider)?.auth;
	if (!auth) throw new Error("Unknown provider " + provider);
	const method = auth.oauth && auth.apiKey?.login ? await ui.select("Login method", ["oauth", "api_key"]) : auth.oauth ? "oauth" : "api_key";
	if (!method) return;
	await models.login(provider, method === "oauth" ? "oauth" : "api_key", {
		signal, notify: event => ui.notify(event.type === "auth_url" ? event.url : JSON.stringify(event)),
		async prompt(p) {
			const cancel = p.signal ? AbortSignal.any([signal, p.signal]) : signal;
			const answer = p.type === "select" ? await ui.select(p.message, p.options.map(o => o.id), { signal: cancel })
				: p.type === "secret" ? await ui.custom<string | undefined>((_, theme, _k, done) => new PasswordDialog(theme, false, cancel, done, p.message))
				: await ui.input(p.message, p.placeholder, { signal: cancel });
			if (answer === undefined) throw new Error("Login cancelled");
			return answer;
		},
	}, { getDeviceId: () => settingsManager.getOrCreateDeviceId() });
	ui.notify("Connected " + provider);
}

function fileArgument(value: string) {
	const quoted = /^(["'])(.*)\1$/su.exec(value.trim());
	return resolve(quoted?.[2] ?? value);
}

export function terminalCommands(runtime: Runtime, ui: DialogUI, signal: AbortSignal, finish: (next?: SessionManager) => void,
	restore: (text: string) => void, reload: () => void, remote?: RemoteWorkspace) {
	const { session: s, workspace } = runtime;
	const { sessionManager: manager, modelRuntime: models, selection, cwd } = s;
	const dir = manager.getCustomSessionDir();
	const source = sessionCommandSource(runtime);
	async function command(name: string, args: string): Promise<false | void> {
		switch (name) {
			case "quit": case "exit": return finish();
			case "clear": case "new":
				if (remote && !await remote.isWorkspaceDirectory(signal)) throw new Error("Remote workspace is no longer available");
				return finish(s.sessionFile ? SessionManager.create(cwd, dir) : SessionManager.inMemory(cwd));
			case "resume": {
				const file = args ? SessionManager.findById(cwd, args, dir) ?? fileArgument(args) : await chooseSession(manager, ui);
				if (!file) return;
				const next = await resumeSession(file, cwd, dir, !!remote, ui);
				if (next) finish(next);
				return;
			}
			case "tree": case "fork": {
				const entries = manager.getEntries().filter(e => e.type === "message" && (name === "tree" || e.message.role === "user"));
				const selected = args || await ui.select("Session tree", entries.map(e => e.id + " " + (e.type === "message" ? e.message.role + " " + JSON.stringify("content" in e.message ? e.message.content : e.message).slice(0, 100) : "")));
				const id = selected?.split(" ")[0];
				if (!id) return;
				if (name === "fork") {
					const file = s.sessionFile;
					if (!file) throw new Error("No saved session");
					const branch = SessionManager.open(file, dir);
					branch.createBranchedSession(id);
					return finish(branch);
				}
				const result = await s.recovery.navigateTree(id);
				if (!result.cancelled) restore(result.editorText ?? "");
				return;
			}
			case "name": {
				const value = args || await ui.input("Session name", s.sessionName);
				if (value) s.setSessionName(value);
				return;
			}
			case "llama":
				if (!models.hasNativeProvider("llama.cpp")) return false;
				return (await import("./views/llama/index.ts")).manageLlama(models, ui, signal);
			case "login": case "logout": return login(runtime, ui, args, name === "logout", signal);
			case "scoped-models": {
				const input = args || await ui.input("Models (comma separated)", s.scopedModels.map(m => m.model.id).join(","));
				if (input === undefined) return;
				const scope = resolveModelScope(input.split(",").map(x => x.trim()).filter(Boolean), models.getAvailableSnapshot());
				if (scope.diagnostics.length) throw new Error(scope.diagnostics.map(d => d.message).join("\n"));
				s.setScopedModels(scope.scopedModels);
				return;
			}
			case "model": {
				const all = models.getAvailableSnapshot();
				const selected = args || await ui.select("Model", all.map(m => m.provider + "/" + m.id));
				if (!selected) return;
				const choice = resolveModelScope([selected], all).scopedModels[0];
				if (!choice) throw new Error("Unknown model " + selected);
				await s.setModel(choice.model);
				if (choice.thinkingLevel) s.setThinkingLevel(choice.thinkingLevel);
				return;
			}
			case "thinking": {
				const levels = s.getAvailableThinkingLevels();
				const value = args || await ui.select("Thinking level", levels);
				const level = levels.find(l => l === value);
				if (level) s.setThinkingLevel(level);
				else if (value) throw new Error("Unsupported thinking level " + value);
				return;
			}
			case "settings": {
				const settings = s.settingsManager;
				const choices = ["theme", "steering", "follow-up", "cache warming", "auto compaction", "retry", "resize images", "block images"];
				const selected = args || await ui.select("Settings", choices);
				if (!selected) return;
				if (selected === "theme") return command("theme", "");
				if (selected === "steering" || selected === "follow-up") {
					const value = await ui.select(selected, ["one-at-a-time", "all"]);
					if (value === "all" || value === "one-at-a-time") {
						if (selected === "steering") s.setSteeringMode(value);
						else s.setFollowUpMode(value);
					}
					return;
				}
				if (selected === "cache warming") {
					const value = await ui.select(selected, ["off", "streaming", "idle"]);
					if (value === "off" || value === "streaming" || value === "idle") s.setCacheWarmingMode(value);
					return;
				}
				const value = await ui.select(selected, ["on", "off"]);
				if (!value) return;
				switch (selected) {
					case "auto compaction": settings.setCompactionEnabled(value === "on"); break;
					case "retry": settings.setRetryEnabled(value === "on"); break;
					case "resize images": settings.setImageAutoResize(value === "on"); break;
					case "block images": settings.setBlockImages(value === "on"); break;
				}
				return;
			}
			case "theme": {
				const value = args || await ui.select("Theme", getAvailableThemes());
				if (value) {
					const result = setTheme(value, true);
					if (result.success) s.settingsManager.setTheme(value);
					else throw new Error(result.error);
				}
				return;
			}
			case "tools": {
				const snapshot = selection.snapshot();
				return openToolSelector(ui, {
					tools: snapshot.tools, onChange(tool, enabled) { selection.set(tool, enabled); return selection.snapshot().tools; },
					...(snapshot.toolDefaultsChanged !== null && { async onPersist() {
						try { ui.notify("Tool defaults saved to " + await selection.persist()); return true; }
						catch (error) { ui.notify(String(error), "error"); return false; }
					} }),
				});
			}
			case "system": {
				const prompt = await s.readSystemPrompt();
				const model = s.model;
				const scope = model ? { provider: model.provider, modelId: model.id, baseUrl: model.baseUrl } : {};
				return ui.custom<void>((tui, theme, _keys, done) => new SystemPromptViewer(prompt, theme, () => tui.terminal.rows, done, scope));
			}
			case "stats": case "session": {
				const stats = await sessionStats(s, workspace);
				return openScrollViewer(ui, report, width => renderStats(stats, width));
			}
			case "telemetry": {
				const value = createLiveTelemetryReport(runtime.telemetry.snapshot());
				return openScrollViewer(ui, report, (width, theme) => renderLiveTelemetry(value, width, theme));
			}
			case "reload": await runtime.reload(signal); reload(); return ui.notify("Reloaded keybindings, settings, models, skills and prompts");
			case "compact": await s.recovery.compact(args); return;
			case "copy": return copyToClipboard(s.getLastAssistantText() ?? "");
			case "import": {
				const path = args || await ui.input("JSONL file");
				if (path) finish(SessionManager.forkFrom(fileArgument(path), cwd, dir));
				return;
			}
			case "export": {
				if (!s.sessionFile) throw new Error("No saved session");
				const json = args === "jsonl" || args.endsWith(".jsonl");
				const path = resolve(!args || args === "jsonl" || args === "html" ? s.sessionId + (json ? ".jsonl" : ".html") : args);
				if (json) await copyFile(s.sessionFile, path);
				else await writeFile(path, await s.exportToHtml());
				return ui.notify("Exported to: " + path);
			}
			case "help": case "hotkeys": return openScrollViewer(ui, report, () => [
				...(Object.keys(APP_KEYBINDINGS) as AppKeybinding[]).flatMap(action => {
					const label = keyDisplayText(action);
					return label ? [label + "  " + APP_KEYBINDINGS[action].description] : [];
				}),
				...listCommands(source).map(c => "/" + c.name + "  " + c.description),
			]);
			default: return false;
		}
	}
	return command;
}
