import { useEffect, useId, useMemo, useState } from "react";
import { Select as SelectPrimitive, Tabs } from "radix-ui";
import { motion } from "motion/react";
import type { SessionView } from "@/features/sessions/session-state.ts";
import type { Query, GlobalQuery, WorkspaceQuery } from "../../../../protocol/queries.ts";
import type { GuiConfigDocument } from "../../../../protocol/config/preferences.ts";
import type { ModuleConfigId } from "../../../../protocol/config/modules.ts";
import type { GlobalSend } from "@/connection/connection.ts";
import { Button } from "@/ui/button.tsx";
import { AnimatedBackground } from "@/ui/motion/animated-background.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select.tsx";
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
import "./settings.css";

type Selection = { category: SettingsCategory; direction: number; visited: Set<SettingsCategory> };
const categories = settingsCategories.map(({ id }) => id);

export function Settings({ session, guiConfig, dispatch, globalQuery, navigating, connected, refreshGuiConfig, coordinator }: {
	session: SessionView | null; guiConfig: GuiConfigDocument | undefined;
	dispatch: GlobalSend; globalQuery: Query<GlobalQuery | WorkspaceQuery>;
	navigating: boolean; connected: boolean; refreshGuiConfig: () => Promise<void>;
	coordinator: ReturnType<typeof useSettingsCoordinator>;
}) {
	useEffect(() => { void refreshGuiConfig(); }, [refreshGuiConfig]);
	const initial = "appearance";
	const [{ category, direction, visited }, setSelection] = useState<Selection>(() => ({
		category: initial, direction: 0, visited: new Set([initial]),
	}));
	const highlightId = useId();
	const ready = session?.state === "ready" ? session : null;
	const snapshot = ready?.snapshot ?? null;
	const active = connected && !navigating ? ready : null;
	const { setDraft, saving, dirtyPages } = coordinator;
	const state = useMemo(() => ({ setDraft, saving }), [setDraft, saving]);
	const selectCategory = (value: string) => {
		const next = categories.find(id => id === value);
		if (!next) return;
		// Radix 的聚焦与点击可连续通知同一分类，保留首次计算的方向。
		setSelection(previous => previous.category === next ? previous : {
			category: next, direction: Math.sign(categories.indexOf(next) - categories.indexOf(previous.category)),
			visited: new Set([...previous.visited, next]),
		});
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
			case "models": return <ModelServicesSettings globalQuery={globalQuery} send={dispatch} disabled={!connected} session={active} />;
			case "model": return module("model", "模型偏好");
			case "tools": return <>{module("tools", "工具选择")}{module("shellTools", "终端执行")}</>;
			case "files": return <>{module("fileTools", "文件访问")}{module("lsp", "代码智能")}
				<LspServers key={snapshot?.cwd} cwd={snapshot?.cwd} query={globalQuery} connected={connected} active={category === "files"} />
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
			case "storage": return <StorageSettings query={globalQuery} send={dispatch} connected={connected} active={category === "storage"} />;
			case "about": return <About />;
		}
	};
	return <SettingsStateContext value={state}>
		<GuiSettingsProvider document={guiConfig} send={dispatch} query={globalQuery} disabled={!connected} refresh={refreshGuiConfig}>
		<Tabs.Root className="settings-shell" orientation="vertical" value={category} onValueChange={selectCategory}>
			<aside className="settings-navigation">
				<motion.div className="settings-navigation-scroll" layoutScroll>
					<Tabs.List className="settings-tabs" aria-label="设置分类">
						{settingsGroups.map(({ title, items }) => <div className="settings-nav-group" key={title}>
							<span className="settings-nav-heading">{title}</span>
							{items.map(({ id, label, icon: Icon }) => <Tabs.Trigger key={id} value={id} asChild>
								<Button variant="ghost" className="animated-background-target" aria-label={label} aria-description={dirtyPages.has(id) ? "未保存" : undefined}>
									<AnimatedBackground active={category === id} layoutId={highlightId} /><Icon aria-hidden="true" /><span>{label}</span>
									{dirtyPages.has(id) && <span className="settings-unsaved" aria-hidden="true">•</span>}
								</Button>
							</Tabs.Trigger>)}
						</div>)}
					</Tabs.List>
					<div className="settings-category-select">
						<Select value={category} onValueChange={selectCategory}>
							<SelectTrigger aria-label="设置分类"><SelectValue /></SelectTrigger>
							<SelectContent>{settingsGroups.map(({ title, items }) => <SelectPrimitive.Group key={title}>
								<SelectPrimitive.Label className="settings-nav-heading">{title}</SelectPrimitive.Label>
								{items.map(({ id, label }) => <SelectItem key={id} value={id}>{label}{dirtyPages.has(id) ? " •" : ""}</SelectItem>)}
							</SelectPrimitive.Group>)}</SelectContent>
						</Select>
					</div>
				</motion.div>
				<SettingsActions count={dirtyPages.size} saving={saving} disabled={!connected} blocked={coordinator.blocked}
					error={coordinator.error} status={coordinator.status} save={() => void coordinator.save()} discard={coordinator.discard} />
			</aside>
			{settingsCategories.map(({ id, label }) => <Tabs.Content key={id} value={id} forceMount asChild><motion.div className="settings-content" layoutScroll>
				<SettingsCategoryContext value={id}><div className="gui-settings" data-direction={direction}>
					{visited.has(id) && <>
						{!["storage", "models", "about"].includes(id) && <SettingsHeading title={label} />}
						{content(id)}
					</>}
				</div></SettingsCategoryContext>
			</motion.div></Tabs.Content>)}
		</Tabs.Root>
		</GuiSettingsProvider>
	</SettingsStateContext>;
}
