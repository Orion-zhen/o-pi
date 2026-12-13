import { join } from "node:path";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import type { AgentInstructions } from "../resources/agent-profile.ts";
import { workspacePrompt } from "./service.ts";
import { hostSite } from "../../workspace/site.ts";
import { loadProjectContextFiles } from "./context-files.ts";
import { directoryInstruction } from "./project-context.ts";

/** 读取本地会话的指令。项目 SYSTEM 文件服从信任决定，普通 AGENTS 文件沿用祖先目录规则。 */
export const localSessionPrompt = (profile?: AgentInstructions) => workspacePrompt(hostSite, { profile, async loadInputs(ctx, includeSystem) {
	const agentDir = getAgentDir();
	const instruction = async (name: string) => (ctx.isProjectTrusted() ? await directoryInstruction(join(ctx.cwd, ".pi"), [name]) : undefined)
		?? await directoryInstruction(agentDir, [name]);
	const [system, append] = includeSystem ? await Promise.all([instruction("SYSTEM.md"), instruction("APPEND_SYSTEM.md")]) : [];
	return { system: system?.content, append: append?.content, files: loadProjectContextFiles({ cwd: ctx.cwd, agentDir }) };
} });
