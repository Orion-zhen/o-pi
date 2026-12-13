import { lstatSync, readFileSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { replaceConfigFile } from "../../harness/config/file.ts";
import { parseAgentDocument, validNewProfileFile, type AgentFile } from "../../harness/context/resources/agent-profile.ts";
import { agentsDirectory } from "../../harness/context/resources/agents.ts";

function readCurrent(path: string) {
	if (!lstatSync(path).isFile()) throw new Error("只能编辑普通文件。");
	return readFileSync(path, "utf8");
}

export async function saveSubagentProfile(source: AgentFile["source"], file: string, original: string | null, content: string | null) {
	if (original === null && source !== "pi") throw new Error("新预设只能创建在 Pi 配置目录。");
	const validName = original === null || process.platform === "win32"
		? validNewProfileFile(file) : file === basename(file);
	if (!file.endsWith(".md") || !validName) throw new Error("预设文件名无效。");
	const path = join(agentsDirectory(source), file);
	if (content === null) {
		if (readCurrent(path) !== original) throw new Error("预设文件已被修改，请重新打开后删除。");
		unlinkSync(path);
		return;
	}
	parseAgentDocument(content);
	await replaceConfigFile(path, original, content, { readCurrent });
}
