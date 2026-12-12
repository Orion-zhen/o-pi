import { join } from "node:path";
import { getAgentDir } from "../session/paths.ts";
import { workspacePrompt } from "./service.ts";
import { hostSite } from "../workspace/site.ts";
import { loadProjectContextFiles } from "./context-files.ts";
import { directoryInstruction } from "./project-context.ts";

/** 读取本地会话的指令。项目 SYSTEM 文件服从信任决定，普通 AGENTS 文件沿用祖先目录规则。 */
export const localSessionPrompt = (profile?: string, startup?: import("../runtime/args.ts").Args) => workspacePrompt(hostSite, { async loadInputs(options, ctx) {
	const agentDir = getAgentDir();
	const instruction = async (name: string) => (ctx.isProjectTrusted() ? await directoryInstruction(join(ctx.cwd, ".pi"), [name]) : undefined)
		?? await directoryInstruction(agentDir, [name]);
	const [system, append] = await Promise.all([profile === undefined ? instruction("SYSTEM.md") : { content: profile }, instruction("APPEND_SYSTEM.md")]);
	if (system) options.customPrompt = system.content;
	else delete options.customPrompt;
	options.appendSystemPrompt = startup?.appendSystemPrompt?.join("\n\n") ?? append?.content ?? "";
	options.contextFiles = startup?.noContextFiles ? [] : loadProjectContextFiles({ cwd: ctx.cwd, agentDir });
} });
