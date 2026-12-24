import { Fragment, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Fade } from "@/ui/motion/animated.tsx";
import { settle } from "@/ui/motion/transitions.ts";
import { Monitor, Moon, RotateCcw, Sun } from "lucide-react";
import { modifierKey } from "@/ui/platform/input-mode.ts";
import { configAt } from "../../../../harness/config/values.ts";
import type { GuiPreferences } from "../../../../protocol/config/preferences.ts";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { editPreference, resetPreferences, sectionKeys, sectionChanged, type GuiSection } from "./gui-settings-draft.ts";
import { useGuiSettings } from "./gui-settings-state.tsx";
import { previewDesktopSystemTheme } from "./use-preferences.ts";
import guiSchema from "../../../../../configs/schemas/gui.schema.json" with { type: "json" };
import { Input } from "@/ui/controls/input.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { Switch } from "@/ui/controls/switch.tsx";
import { ToggleGroup, ToggleGroupItem } from "@/ui/controls/toggle-group.tsx";
import { animateThemeChange } from "@/ui/theme/transition.ts";
import { FontPicker } from "./font-picker.tsx";
import { useLocalFonts } from "./use-local-fonts.ts";
import { ThemeColorPicker } from "./theme-color-picker.tsx";
import { MaterialSettings, type MaterialPreferencePath } from "./material-settings.tsx";
import { SourceEditor } from "@/forms/source-editor.tsx";
import { SettingsSection, SettingsRow, SettingsSourceButton } from "@/forms/settings-controls.tsx";
import { SettingsNumber } from "@/forms/number.tsx";
import "./gui-settings.css";

type PreferencePath = MaterialPreferencePath | ["theme" | "theme_color" | "send_shortcut" | typeof desktopSwitches[number][0]]
	| ["fonts", keyof GuiPreferences["fonts"]] | ["font_sizes", keyof GuiPreferences["font_sizes"]] | ["desktop_web", keyof GuiPreferences["desktop_web"]];

const desktopSwitches = [
	["prevent_sleep_while_running", "执行任务时防止空闲睡眠"],
	["open_file_links_externally", "使用外部应用打开文件链接"],
] as const;

const themeIcons: Record<string, typeof Monitor> = { system: Monitor, light: Sun, dark: Moon };

export function GuiSettings({ title, section }: { title: string; section: GuiSection }) {
	const state = useGuiSettings();
	const [editing, setEditing] = useState(false);
	const localFonts = useLocalFonts();
	if (!state) return <SettingsSection title={title}><Feedback message="读取中…" /></SettingsSection>;
	const { document, blocked, update, changeSource } = state;
	const changed = !editing && section !== "conversation" && document.state === "ready" && sectionChanged(document.defaults, document.value, section);
	const actions = <div className="gui-preference-actions">
		<motion.div layout="position" transition={settle} className="settings-heading-actions">
			<SettingsSourceButton file="gui.jsonc" source={editing} disabled={blocked || editing && document.state === "error"} onClick={() => setEditing(!editing)} />
		</motion.div>
		<AnimatePresence initial={false} mode="popLayout" anchorX="right">
			{changed && <Fade key="reset" className="settings-heading-actions">
				<IconButton size="icon-sm" label={`重置${title}`} tooltip="恢复默认" disabled={blocked}
					onClick={() => update(document, resetPreferences(document, sectionKeys[section]))}><RotateCcw /></IconButton>
			</Fade>}
		</AnimatePresence>
	</div>;
	if (editing || document.state === "error") return <div className="settings-module">
		<SettingsSection title={title} actions={actions} source={editing}>
			{editing && <SourceEditor file={document.path} label="GUI 设置 JSONC" value={document.content ?? ""} disabled={blocked} onChange={(content) => changeSource(content, section)} />}
			<Feedback message={document.state === "error" ? document.message : ""} tone="error" />
		</SettingsSection>
	</div>;
	const { value: prefs, defaults } = document;
	const change = (path: PreferencePath, value: string | string[] | number | boolean | undefined) => update(document, editPreference(document, path, value));
	const override = (path: PreferencePath, value: string | number | boolean) => change(path, value === configAt(defaults, path) ? undefined : value);
	const row = (...path: PreferencePath) => {
		const read = (config: GuiPreferences) => path[0] === "theme_color" ? config.theme_color.toUpperCase() : configAt(config, path);
		return { disabled: blocked, reset: { value: read(prefs), defaultValue: read(defaults), apply: () => change(path, undefined) } };
	};
	const webDisabled = blocked || !prefs.desktop_web.enabled;
	const { desktop_web, font_sizes, theme, send_shortcut } = guiSchema.properties;
	return <div className="settings-module">
		{section === "appearance" ? <>
				<SettingsSection title="主题配色" actions={actions}><div className="settings-fields">
					<SettingsRow label="主题" {...row("theme")}>
						<ToggleGroup animated type="single" size="sm" className="settings-preference-toggle" aria-label="主题" value={prefs.theme} disabled={blocked}>
							{theme.oneOf.map(({ const: value, title }) => {
								const Icon = themeIcons[value];
								return <ToggleGroupItem key={value} value={value}
									onClick={(event) => {
										const current = prefs.theme;
										if (value === current) return;
										const updateTheme = () => override(["theme"], value);
										if (window.opi && value === "system") return previewDesktopSystemTheme(event.currentTarget, updateTheme);
										const systemTheme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
										if ((current === "system" ? systemTheme : current) === (value === "system" ? systemTheme : value)) updateTheme();
										else animateThemeChange(event.currentTarget, updateTheme);
									}}>
									{Icon && <Icon aria-hidden="true" />}{title}
								</ToggleGroupItem>;
							})}
						</ToggleGroup>
					</SettingsRow>
					<SettingsRow label="主题色" {...row("theme_color")}>
						<ThemeColorPicker savedValue={state.latest.state === "ready" ? state.latest.value.theme_color : defaults.theme_color}
							value={prefs.theme_color} defaultValue={defaults.theme_color} disabled={blocked} change={(color) => override(["theme_color"], color)} />
					</SettingsRow>
				</div></SettingsSection>
				<SettingsSection title="字体排版">
					<div className="settings-fields">{([["ui", "界面字体"], ["code", "代码字体"]] as const).map(([kind, label]) =>
						<SettingsRow key={kind} label={label} layout="fluid" {...row("fonts", kind)}>
							<FontPicker kind={kind} label={label} value={prefs.fonts[kind]} disabled={blocked} local={localFonts}
								onChange={(fonts) => change(["fonts", kind], fonts)} />
						</SettingsRow>)}
					{([["ui", "界面字号"], ["chat", "对话字号"], ["code", "代码字号"]] as const).map(([kind, label]) =>
						<SettingsRow key={kind} label={label} {...row("font_sizes", kind)}>
							<SettingsNumber label={label} value={prefs.font_sizes[kind]} step={0.5} unit="px" disabled={blocked}
								limits={font_sizes.properties[kind]}
								change={(size) => override(["font_sizes", kind], size)} />
						</SettingsRow>)}</div>
					<TypographyPreview />
				</SettingsSection>
				<MaterialSettings value={prefs.materials} defaults={defaults.materials} theme={prefs.theme} disabled={blocked}
					change={change}
					reset={(region, keys) => update(document, resetPreferences(document, keys, ["materials", region]))} />
			</> : section === "desktop" ? <>
			<SettingsSection title="桌面行为" actions={actions}><div className="settings-fields">
				{desktopSwitches.map(([key, label]) => <SettingsRow key={key} label={label} {...row(key)}>
					<Switch aria-label={label} checked={prefs[key]} disabled={blocked} onCheckedChange={(value) => override([key], value)} />
				</SettingsRow>)}
			</div></SettingsSection>
			<SettingsSection title="桌面 Web 访问" actions={<span className="settings-badge">重启生效</span>}>
				<div className="settings-fields">
					<SettingsRow label="Web 访问" {...row("desktop_web", "enabled")}>
						<Switch aria-label="Web 访问" checked={prefs.desktop_web.enabled} disabled={blocked}
							onCheckedChange={(value) => change(["desktop_web", "enabled"], value)} />
					</SettingsRow>
					<SettingsRow label="监听地址" layout="fluid" {...row("desktop_web", "host")}>
						<Input aria-label="监听地址" value={prefs.desktop_web.host} disabled={webDisabled} required pattern="\S+"
							onChange={(event) => change(["desktop_web", "host"], event.target.value)} />
					</SettingsRow>
					<SettingsRow label="端口（0 自动分配）" {...row("desktop_web", "port")}>
						<SettingsNumber label="监听端口" value={prefs.desktop_web.port} limits={desktop_web.properties.port} step={1} disabled={webDisabled}
							change={(value) => change(["desktop_web", "port"], value)} />
					</SettingsRow>
				</div>
				<p className="settings-warning">免登录，勿暴露到公网。</p>
			</SettingsSection>
		</> : <SettingsSection title={title} actions={actions}><div className="settings-fields">
				<SettingsRow label="发送快捷键" {...row("send_shortcut")}>
					<ToggleGroup animated type="single" size="sm" className="settings-preference-toggle" aria-label="发送快捷键" value={prefs.send_shortcut} disabled={blocked}
						onValueChange={(value) => { if (value) override(["send_shortcut"], value); }}>
						{send_shortcut.enum.map((value) => {
							const keys = value.split("-").map((key) => key === "mod" ? modifierKey() : key === "enter" ? "Enter" : key);
							const separator = keys.includes("⌘") ? " " : "+";
							return <ToggleGroupItem key={value} value={value} className="shortcut-keys" aria-label={keys.join(separator)}>
								{keys.map((key, index) => <Fragment key={key}>{index > 0 && separator}<kbd>{key}</kbd></Fragment>)}
							</ToggleGroupItem>;
						})}
					</ToggleGroup>
				</SettingsRow>
			</div></SettingsSection>}
	</div>;
}

function TypographyPreview() {
	return <div className="typography-preview" aria-label="字体预览">
		<strong>界面文字 Interface</strong><small>辅助信息、时间与状态</small>
		<p>对话正文：你好，世界。Hello, world. 0123456789 → ≠ ✓ 😀</p>
		<pre><code>{'const message = "你好，世界";\nconsole.log(message);'}</code></pre>
	</div>;
}
