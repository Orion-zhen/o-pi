import { useEffect, useId, useLayoutEffect, useMemo, useRef } from "react";
import { Tabs } from "radix-ui";
import { AnimatePresence, motion } from "motion/react";
import { ChevronRight } from "lucide-react";
import type { SessionView } from "@/features/sessions/session-state.ts";
import type { Query, GlobalQuery, WorkspaceQuery } from "../../../../protocol/queries.ts";
import type { GuiConfigDocument } from "../../../../protocol/config/preferences.ts";
import type { ModuleConfigId } from "../../../../protocol/config/modules.ts";
import type { GlobalSend } from "@/connection/connection.ts";
import { Button } from "@/ui/controls/button.tsx";
import { AnimatedBackground } from "@/ui/motion/animated-background.tsx";
import { InlineFade } from "@/ui/motion/animated.tsx";
import { dismiss, panelSlide, settle } from "@/ui/motion/transitions.ts";
import { AgentSettings } from "@/features/sessions/settings.tsx";
import { NotificationSettings } from "@/features/preferences/notifications.tsx";
import { GuiSettings } from "@/features/preferences/gui-settings.tsx";
import { GuiSettingsProvider } from "@/features/preferences/gui-settings-state.tsx";
import { ModuleSettings } from "@/features/modules/module-settings.tsx";
import { LspServers } from "@/features/workspace/lsp-servers.tsx";
import { McpSettings } from "@/features/mcp/mcp-settings.tsx";
import { ModelServicesSettings } from "@/features/models/services/model-services-settings.tsx";
import { StorageSettings } from "@/features/storage/storage-settings.tsx";
import { SshSettings } from "@/features/ssh/ssh-settings.tsx";
import { SubagentProfilesSettings } from "@/features/subagent/profile-settings.tsx";
import { SettingsActions, SettingsHeading, SettingsSection } from "@/forms/settings-controls.tsx";
import { About } from "./about.tsx";
import { settingsCategories, settingsGroups, type SettingsCategory } from "./navigation.ts";
import { SettingsCategoryContext, SettingsStateContext, type useSettingsCoordinator } from "@/forms/drafts.tsx";
import type { useSettingsNavigation } from "./use-navigation.ts";
import "./settings.css";

export function Settings({ session, guiConfig, dispatch, globalQuery, workspaceQuery, navigating, connected, refreshGuiConfig, coordinator, navigation }: {
	session: SessionView | null; guiConfig: GuiConfigDocument | undefined;
	dispatch: GlobalSend; globalQuery: Query<GlobalQuery>; workspaceQuery: Query<WorkspaceQuery>;
	navigating: boolean; connected: boolean; refreshGuiConfig: () => Promise<void>;
	coordinator: ReturnType<typeof useSettingsCoordinator>;
	navigation: ReturnType<typeof useSettingsNavigation>;
}) {
	useEffect(() => { void refreshGuiConfig(); }, [refreshGuiConfig]);
	const { category, mode, direction, visited, measure, select } = navigation;
	const wide = mode === "wide";
	const showDetail = mode === "detail";
	const center = { animate: panelSlide.center, transition: wide ? { duration: 0 } : settle };
	const current = wide || showDetail ? category : null;
	const highlightId = useId();
	const row = useRef<HTMLButtonElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const lastMode = useRef(mode);
	useLayoutEffect(() => {
		const previous = lastMode.current;
		lastMode.current = mode;
		if (!previous) return;
		const focused = document.activeElement;
		const lostFocus = focused === document.body || focused?.closest("[inert]");
		if (mode === "index" || (mode === "wide" && previous === "index" && lostFocus)) row.current?.focus();
		else if ((mode === "detail" && previous === "index") || lostFocus) {
			list.current?.parentElement?.querySelector<HTMLElement>(".settings-content:not([inert])")?.focus({ preventScroll: true });
		}
	}, [mode]);
	const ready = session?.state === "ready" ? session : null;
	const snapshot = ready?.snapshot ?? null;
	const active = connected && !navigating ? ready : null;
	const { setDraft, saving, dirtyPages } = coordinator;
	const state = useMemo(() => ({ setDraft, saving }), [setDraft, saving]);
	const CategoryList = wide ? Tabs.List : "nav";
	const selectTab = (value: string) => {
		const next = settingsCategories.find(item => item.id === value);
		if (next) select(next.id);
	};
	const module = (id: ModuleConfigId, title: string) => <ModuleSettings id={id} title={title} query={globalQuery} send={dispatch}
		disabled={!connected} models={snapshot?.models ?? []} currentModel={snapshot?.model ?? null} tools={snapshot?.tools ?? []} />;
	const content = (id: SettingsCategory) => {
		switch (id) {
			case "appearance": return <GuiSettings title="界面外观" section="appearance" />;
			case "conversation": return <>
				<GuiSettings title="消息输入" section="conversation" />
				{session ? <AgentSettings key={session.target.id} snapshot={snapshot}
					send={session.send} query={session.query} disabled={!active?.snapshot.canChangeSession} />
					: <SettingsSection title="会话行为"><p className="settings-empty">未选择工作区</p></SettingsSection>}
				{module("autoTitle", "自动标题")}
			</>;
			case "notices": return <>{module("notices", "消息通知")}{!window.opi && <NotificationSettings />}</>;
			case "desktop": return <GuiSettings title="桌面应用" section="desktop" />;
			case "models": return <ModelServicesSettings globalQuery={globalQuery} send={dispatch} disabled={!connected}
				session={navigating || session?.state === "loading" ? "loading" : ready} />;
			case "model": return module("model", "模型偏好");
			case "tools": return <>{module("tools", "工具选择")}{module("shellTools", "终端执行")}</>;
			case "files": return <>{module("fileTools", "文件访问")}{module("lsp", "代码智能")}
				<LspServers key={snapshot?.cwd} cwd={snapshot?.cwd} query={workspaceQuery} connected={connected} active={current === "files"} />
			</>;
			case "web": return module("webTools", "网络访问");
			case "agents": return <>
				{module("subagent", "子代理")}
				<SubagentProfilesSettings query={globalQuery} send={dispatch} disabled={!connected}
					models={snapshot?.models ?? []} tools={snapshot?.tools ?? []} />
			</>;
			case "resources": return module("resources", "项目资源");
			case "security": return module("approvalGate", "权限审批");
			case "connections": return <>
				<McpSettings query={globalQuery} send={dispatch} disabled={!connected} />
				{module("discordPresence", "Discord 状态")}
			</>;
			case "ssh": return <SshSettings query={globalQuery} send={dispatch} disabled={!connected} />;
			case "storage": return <StorageSettings query={globalQuery} send={dispatch} connected={connected} active={current === "storage"} />;
			case "about": return <About />;
		}
	};
	return <SettingsStateContext value={state}>
		<GuiSettingsProvider document={guiConfig} send={dispatch} query={globalQuery} disabled={!connected} refresh={refreshGuiConfig}>
		<Tabs.Root ref={measure} className="settings-shell" data-compact={!wide || undefined} orientation="vertical" value={category} onValueChange={selectTab}>
			<motion.div className="settings-navigation" ref={list} layoutScroll inert={showDetail} aria-hidden={showDetail}
				initial={false} {...(showDetail ? { animate: panelSlide.before, transition: dismiss } : center)}>
				<CategoryList className="settings-tabs" aria-label="设置分类">
					{settingsGroups.map(({ title, items }) => <div className="settings-nav-group" key={title} {...(!wide && { role: "group", "aria-label": title })}>
						<span className="settings-nav-heading">{title}</span>
						{items.map(({ id, label, icon: Icon }) => {
							const dirty = dirtyPages.has(id);
							const button = <Button key={id} ref={category === id ? row : null} variant="ghost" className="animated-background-target"
								aria-label={label} aria-description={dirty ? "未保存" : undefined} onClick={wide ? undefined : () => select(id)}>
								{wide && <AnimatedBackground active={category === id} layoutId={highlightId} />}
								<Icon aria-hidden="true" /><span className="settings-nav-label">{label}</span>
								<AnimatePresence initial={false}>{dirty && <InlineFade className="settings-unsaved" aria-hidden="true">•</InlineFade>}</AnimatePresence>
								{!wide && <ChevronRight className="settings-nav-arrow" aria-hidden="true" />}
							</Button>;
							return wide ? <Tabs.Trigger key={id} value={id} asChild>{button}</Tabs.Trigger> : button;
						})}
					</div>)}
				</CategoryList>
			</motion.div>
			{settingsCategories.map(({ id, label }) => <Tabs.Content key={id} value={id} forceMount asChild
				{...(!wide && { role: "region", "aria-labelledby": undefined, "aria-label": `设置：${label}`, tabIndex: -1 })}>
				<motion.div className="settings-content" layoutScroll inert={current !== id} aria-hidden={current !== id}
					initial={false} {...(wide || current === id ? center : { animate: panelSlide.after, transition: dismiss })}>
					{visited.has(id) && <SettingsCategoryContext value={id}><div className="gui-settings" data-direction={current === id ? direction : 0}>
						{!["storage", "models", "about"].includes(id) && <SettingsHeading title={label} />}
						{content(id)}
					</div></SettingsCategoryContext>}
				</motion.div>
			</Tabs.Content>)}
			<SettingsActions count={dirtyPages.size} saving={saving} disabled={!connected} blocked={coordinator.blocked}
				error={coordinator.error} status={coordinator.status} save={() => void coordinator.save()} discard={coordinator.discard} />
		</Tabs.Root>
		</GuiSettingsProvider>
	</SettingsStateContext>;
}
