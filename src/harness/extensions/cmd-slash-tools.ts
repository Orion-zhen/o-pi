import type { ToolSelectionItem } from "../tool-defaults/types.ts";
import { ToolSelectionController } from "../tool-defaults/controller.ts";
import { canPresent, type Presenter } from "../presentation/presenter.ts";
import { type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadAgentCatalog, type AgentProject } from "../subagent/agents.ts";
import { createSessionToolSelection, type ToolStartupOptions } from "../tool-defaults/initial.ts";
import type { LoadToolDefaults } from "../tool-defaults/source.ts";

interface ToolSelectorModule {
	openToolSelector(
		ui: ExtensionContext["ui"],
		options: {
			tools: readonly ToolSelectionItem[];
			onChange(toolName: string, enabled: boolean): ToolSelectionItem[];
			onPersist?(): Promise<boolean>;
		},
	): Promise<void>;
}
type ToolSelectorLoader = () => Promise<ToolSelectorModule>;

export interface ToolSelectorPresentation {
	loadTui?: ToolSelectorLoader;
	gui?: Presenter<(controller: ToolSelectionController) => void>;
	bindController?: (controller: ToolSelectionController) => void;
}

/** 注册工具选择器，在会话切换和重载时应用对应的工具集合。 */
export function createToolsExtension({ loadTui, gui, bindController, loadDefaults, platform, agentProject, startup }: ToolSelectorPresentation & {
	startup: ToolStartupOptions;
	loadDefaults: LoadToolDefaults;
	platform: NodeJS.Platform;
	agentProject(ctx: ExtensionContext): AgentProject;
}): (pi: ExtensionAPI) => void {
	const bindSelection = createSessionToolSelection(startup, loadDefaults,
		ctx => canPresent(ctx, gui) || ctx.mode === "tui" && loadTui !== undefined);
	return function toolsExtension(pi: ExtensionAPI): void {
		const controller = new ToolSelectionController(pi, platform);
		bindController?.(controller);

		bindSelection(pi, async (ctx, selection, project) => {
			const catalog = await loadAgentCatalog(agentProject(ctx));
			controller.refresh(catalog.agents.length > 0, selection, ctx.sessionManager, project);
		});

		pi.registerCommand("tools", {
			description: "Enable/disable tools",
			handler: async (_args, ctx) => {
				if (gui !== undefined && canPresent(ctx, gui)) {
					gui.show(controller);
					return;
				}
				if (ctx.mode !== "tui" || loadTui === undefined) {
					ctx.ui.notify("/tools requires TUI mode", "error");
					return;
				}

				const { openToolSelector } = await loadTui();
				await openToolSelector(ctx.ui, {
					tools: controller.listTools(),
					onChange(toolName, enabled) {
						controller.set(toolName, enabled);
						return controller.listTools();
					},
					...(controller.canPersistDefaults && {
						async onPersist() {
							try {
								const filePath = await controller.persistDefaults();
								ctx.ui.notify(`Tool defaults saved to ${filePath}`);
								return true;
							} catch (error) {
								ctx.ui.notify(`Could not save tool defaults: ${error instanceof Error ? error.message : String(error)}`, "error");
								return false;
							}
						},
					}),
				});
			},
		});
	};
}
