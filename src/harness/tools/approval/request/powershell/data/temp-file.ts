import { isFullyQualifiedPath } from "../../../../../platform/storage/paths.ts";
import { rulePath, type ApprovalPaths } from "../../path.ts";
import type { SyntaxNode } from "../../../../../platform/syntax-tree/types.ts";
import type { ShellArgv } from "../../../types.ts";
import type { FileMutation } from "./members.ts";
import { lookup, type Environment, type Flow, type ValueType } from "../state/flow.ts";
import { scalar } from "../state/values.ts";

/** 只保留生成文件的父目录。展示名不是可传播的标量或可记忆的精确目标。 */
export function temporaryFileTarget(directory: string) {
	return { kind: "path", value: `${directory.replace(/\/$/u, "")}/<temporary>.tmp`, shape: { directory, name: "temporary" } } as const;
}

export function temporaryFileOperand(source: string, directory: string) {
	return { source, singleField: true, generatedFile: { directory, name: "temporary" } } as const;
}

/** 只建模对原文件的一次写入或删除。内容不是额外的路径，但仍是策略可见的参数。 */
export function temporaryFileMutation(call: FileMutation, source: string, flow: Flow, env: Environment, infer: (node: SyntaxNode, flow: Flow) => ValueType | undefined) {
	const [path, content, encoding] = call.args;
	const directory = path && scalar(path, flow, env)?.tempFileDirectory;
	if (!path || !directory || call.args.length > 3) return;
	const operand = temporaryFileOperand(path.text, directory);
	if (call.name === "delete") {
		if (content) return;
		const commands: ShellArgv[] = [["remove-item", "-literalpath", operand]];
		return { action: "execute", target: { kind: "command", value: source }, commands } as const;
	}
	const bytes = call.name === "writeallbytes";
	if (!content || infer(content, flow) !== (bytes ? "bytes" : "string")) return;
	if (encoding && (bytes || infer(encoding, flow) !== "encoding")) return;
	const write = call.name === "appendalltext" ? "add-content" : "set-content";
	const values = scalar(content, flow, env)?.values ?? [undefined];
	const commands = values.map((v): ShellArgv => [write, "-literalpath", operand, "-value", v ?? { source: content.text, unresolved: true }]);
	return { action: "write_file", target: temporaryFileTarget(directory), commands } as const;
}

export function powerShellTemporaryNames(paths: ApprovalPaths["pathApi"]) {
	return paths.sep === "\\" ? ["TMP", "TEMP", "USERPROFILE"] : ["TMPDIR"];
}

export function temporaryFileDirectory(flow: Flow, env: Environment): string | undefined {
	if (flow.uncertain) return;
	const paths = env.site.pathApi;
	// Windows 在缺少目录变量时可退回系统目录，不能用宿主进程的 os.tmpdir() 代替。
	let dir = paths.sep === "/" ? "/tmp" : undefined;
	for (const name of powerShellTemporaryNames(paths)) {
		const key = flow.envKey(name);
		if (!flow.env.has(key) && !env.values.has(key)) continue;
		const { values } = lookup({ scope: "env", name: key }, flow, env);
		if (values.length !== 1 || !values[0]) return;
		dir = values[0]; break;
	}
	if (dir && !/[\x00-\x1f*?`\[\]]/u.test(dir) && isFullyQualifiedPath(dir, paths)) return rulePath(paths.resolve(dir), paths);
}
