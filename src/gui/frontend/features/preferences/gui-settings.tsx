import { Fragment, useId, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Fade } from "@/ui/motion/animated.tsx";
import { settle } from "@/ui/motion/transitions.ts";
import { Monitor, Moon, RotateCcw, Sun } from "lucide-react";
import { modifierKey } from "@/ui/input-mode.ts";
import { IconButton } from "@/ui/icon-button.tsx";
import { editPreference, resetSection, sectionChanged, type GuiSection } from "./gui-settings-draft.ts";
import { useGuiSettings } from "./gui-settings-state.tsx";
import { previewDesktopSystemTheme } from "./use-preferences.ts";
import guiSchema from "../../../../../agent/schemas/gui.schema.json" with { type: "json" };
import { Input } from "@/ui/input.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { Switch } from "@/ui/switch.tsx";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group.tsx";
import { AnimatedBackground } from "@/ui/motion/animated-background.tsx";
import { animateThemeChange } from "@/ui/theme/transition.ts";
import { FontPicker } from "./font-picker.tsx";
import { useLocalFonts } from "./use-local-fonts.ts";
import { ThemeColorPicker } from "./theme-color-picker.tsx";
import { MaterialSettings, type MaterialPreferencePath } from "./material-settings.tsx";
import { SourceEditor } from "@/forms/source-editor.tsx";
import { SettingsSection, SettingsRow, SettingsSourceButton } from "@/forms/settings-controls.tsx";
import { SettingsNumber } from "@/forms/number.tsx";
import "./gui-settings.css";

type PreferencePath = MaterialPreferencePath | ["theme"] | ["theme_color"] | ["send_shortcut"] | ["open_file_links_externally"] | ["prevent_sleep_while_running"] | ["fonts", "ui" | "code"] | ["font_sizes", "ui" | "chat" | "code"] | ["desktop_web", "enabled" | "host" | "port"];

const themeIcons: Record<string, typeof Monitor> = { system: Monitor, light: Sun, dark: Moon };

export function GuiSettings({ title, section }: { title: string; section: GuiSection }) {
	const themeHighlightId = useId();
	const shortcutHighlightId = useId();
	const state = useGuiSettings();
	const [editing, setEditing] = useState(false);
	const localFonts = useLocalFonts();
	if (!state) return <SettingsSection title={title}><Feedback message="读取中…" /></SettingsSection>;
	const { document, blocked, update, changeSource } = state;
	const changed = document.state === "ready" && sectionChanged(document.defaults, document.value, section);
	const actions = <div className="gui-preference-actions">
		<motion.div layout="position" transition={settle} className="settings-heading-actions">
			<SettingsSourceButton file="gui.jsonc" source={editing} disabled={blocked || editing && document.state === "error"} onClick={() => setEditing(!editing)} />
		</motion.div>
		<AnimatePresence initial={false} mode="popLayout" anchorX="right">
			{!editing && section !== "conversation" && document.state === "ready" && changed && <Fade key="reset" className="settings-heading-actions">
				<IconButton size="icon-sm" label={`重置${title}`} tooltip="恢复默认" disabled={blocked}
					onClick={() => update(document, resetSection(document, section))}><RotateCcw /></IconButton>
			</Fade>}
		</AnimatePresence>
	</div>;
	if (editing || document.state === "error") return <div className="settings-module">
		<SettingsSection title={title} actions={actions} source={editing}>
			{editing && <SourceEditor file={document.path} label="GUI 设置 JSONC" value={document.content} disabled={blocked} onChange={(content) => changeSource(content, section)} />}
			<Feedback message={document.state === "error" ? document.message : ""} tone="error" />
		</SettingsSection>
	</div>;
	const change = (path: PreferencePath, value: string | string[] | number | boolean | undefined) => update(document, editPreference(document, path, value));
	return <div className="settings-module">
		{section === "appearance" ? <>
				<SettingsSection title="主题配色" actions={actions}><div className="settings-fields">
					<SettingsRow label="主题" reset={{ value: document.value.theme, defaultValue: document.defaults.theme, apply: () => change(["theme"], undefined) }} disabled={blocked}>
						<ToggleGroup type="single" size="sm" className="settings-preference-toggle" aria-label="主题" value={document.value.theme} disabled={blocked}>
							{guiSchema.properties.theme.oneOf.map(({ const: value, title }) => {
								const Icon = themeIcons[value];
								return <ToggleGroupItem key={value} value={value} className="animated-background-target"
									onClick={(event) => {
										const current = document.value.theme;
										if (value === current) return;
										const updateTheme = () => change(["theme"], value === document.defaults.theme ? undefined : value);
										if (window.opi && value === "system") return previewDesktopSystemTheme(event.currentTarget, updateTheme);
										const systemTheme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
										if ((current === "system" ? systemTheme : current) === (value === "system" ? systemTheme : value)) updateTheme();
										else animateThemeChange(event.currentTarget, updateTheme);
									}}>
									<AnimatedBackground active={document.value.theme === value} layoutId={themeHighlightId} />
									{Icon && <Icon aria-hidden="true" />}{title ?? value}
								</ToggleGroupItem>;
							})}
						</ToggleGroup>
					</SettingsRow>
					<SettingsRow label="主题色" reset={{ value: document.value.theme_color.toUpperCase(), defaultValue: document.defaults.theme_color.toUpperCase(), apply: () => change(["theme_color"], undefined) }} disabled={blocked}>
						<ThemeColorPicker savedValue={state.latest.state === "ready" ? state.latest.value.theme_color : document.defaults.theme_color} value={document.value.theme_color} defaultValue={document.defaults.theme_color} disabled={blocked}
							change={(color) => change(["theme_color"], color === document.defaults.theme_color ? undefined : color)} />
					</SettingsRow>
				</div></SettingsSection>
				<SettingsSection title="字体排版">
					<div className="settings-fields">{(["ui", "code"] as const).map((kind) => <SettingsRow key={kind} label={kind === "ui" ? "界面字体" : "代码字体"} layout="fluid"
						reset={{ value: document.value.fonts[kind], defaultValue: document.defaults.fonts[kind], apply: () => change(["fonts", kind], undefined) }} disabled={blocked}>
						<FontPicker kind={kind} value={document.value.fonts[kind]} disabled={blocked} local={localFonts}
							onChange={(fonts) => change(["fonts", kind], fonts.length === 0 ? undefined : fonts)} />
					</SettingsRow>)}
					{([["ui", "界面字号"], ["chat", "对话字号"], ["code", "代码字号"]] as const).map(([kind, label]) =>
						<SettingsRow key={kind} label={label} reset={{ value: document.value.font_sizes[kind], defaultValue: document.defaults.font_sizes[kind], apply: () => change(["font_sizes", kind], undefined) }} disabled={blocked}>
							<SettingsNumber label={label} value={document.value.font_sizes[kind]} min={8} max={48} step={0.5} unit="px" disabled={blocked}
								change={(size) => change(["font_sizes", kind], size === document.defaults.font_sizes[kind] ? undefined : size)} />
						</SettingsRow>)}</div>
					<TypographyPreview />
				</SettingsSection>
				<MaterialSettings value={document.value.materials} defaults={document.defaults.materials} theme={document.value.theme} disabled={blocked}
					change={change}
					reset={(region, keys) => update(document, keys.reduce((draft, key) => editPreference(draft, ["materials", region, key], undefined), document))} />
			</> : section === "desktop" ? <>
			<SettingsSection title="桌面行为" actions={actions}><div className="settings-fields">
				<SettingsRow label="执行任务时防止空闲睡眠" reset={{ value: document.value.prevent_sleep_while_running, defaultValue: document.defaults.prevent_sleep_while_running, apply: () => change(["prevent_sleep_while_running"], undefined) }} disabled={blocked}>
					<Switch aria-label="执行任务时防止空闲睡眠" checked={document.value.prevent_sleep_while_running} disabled={blocked}
						onCheckedChange={(value) => change(["prevent_sleep_while_running"], value === document.defaults.prevent_sleep_while_running ? undefined : value)} />
				</SettingsRow>
				<SettingsRow label="使用外部应用打开文件链接" reset={{ value: document.value.open_file_links_externally, defaultValue: document.defaults.open_file_links_externally, apply: () => change(["open_file_links_externally"], undefined) }} disabled={blocked}>
					<Switch aria-label="使用外部应用打开文件链接" checked={document.value.open_file_links_externally} disabled={blocked}
						onCheckedChange={(value) => change(["open_file_links_externally"], value === document.defaults.open_file_links_externally ? undefined : value)} />
				</SettingsRow>
			</div></SettingsSection>
			<SettingsSection title="桌面 Web 访问" actions={<span className="settings-badge">重启生效</span>}>
				<div className="settings-fields">
					<SettingsRow label="Web 访问" reset={{ value: document.value.desktop_web.enabled, defaultValue: document.defaults.desktop_web.enabled, apply: () => change(["desktop_web", "enabled"], undefined) }} disabled={blocked}>
						<Switch aria-label="Web 访问" checked={document.value.desktop_web.enabled} disabled={blocked}
							onCheckedChange={(value) => change(["desktop_web", "enabled"], value)} />
					</SettingsRow>
					<SettingsRow label="监听地址" layout="fluid" reset={{ value: document.value.desktop_web.host, defaultValue: document.defaults.desktop_web.host, apply: () => change(["desktop_web", "host"], undefined) }} disabled={blocked}>
						<Input aria-label="监听地址" value={document.value.desktop_web.host} disabled={blocked || !document.value.desktop_web.enabled} required pattern="\S+"
							onChange={(event) => change(["desktop_web", "host"], event.target.value)} />
					</SettingsRow>
					<SettingsRow label="端口（0 自动分配）" reset={{ value: document.value.desktop_web.port, defaultValue: document.defaults.desktop_web.port, apply: () => change(["desktop_web", "port"], undefined) }} disabled={blocked}>
						<SettingsNumber label="监听端口" value={document.value.desktop_web.port} min={0} max={65535} step={1} disabled={blocked || !document.value.desktop_web.enabled}
							change={(value) => change(["desktop_web", "port"], value)} />
					</SettingsRow>
				</div>
				<p className="settings-warning">免登录，勿暴露到公网。</p>
			</SettingsSection>
		</> : <SettingsSection title={title} actions={actions}><div className="settings-fields">
				<SettingsRow label="发送快捷键" reset={{ value: document.value.send_shortcut, defaultValue: document.defaults.send_shortcut, apply: () => change(["send_shortcut"], undefined) }} disabled={blocked}>
					<ToggleGroup type="single" size="sm" className="settings-preference-toggle" aria-label="发送快捷键" value={document.value.send_shortcut} disabled={blocked}
						onValueChange={(value) => { if (value) change(["send_shortcut"], value === document.defaults.send_shortcut ? undefined : value); }}>
						{guiSchema.properties.send_shortcut.enum.map((value) => {
							const keys = value.split("-").map((key) => key === "mod" ? modifierKey() : key === "enter" ? "Enter" : key);
							const separator = keys.includes("⌘") ? " " : "+";
							return <ToggleGroupItem key={value} value={value} className="animated-background-target shortcut-keys" aria-label={keys.join(separator)}>
								<AnimatedBackground active={document.value.send_shortcut === value} layoutId={shortcutHighlightId} />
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
