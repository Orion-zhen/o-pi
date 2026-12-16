import path from "node:path";
import type { SyntaxNode } from "../../../../../platform/syntax-tree/types.ts";
import type { ShellArgv } from "../../../types.ts";
import type { Environment, Flow } from "../state/flow.ts";
import { filePath } from "../state/locations.ts";
import { scalar } from "../state/values.ts";
import { temporaryFileOperand } from "./temp-file.ts";

/** .NET 使用进程工作目录解析相对路径，不随 Set-Location 改变。 */
function readPath(value: string | undefined, cwd: string | undefined, paths: typeof path): string | undefined {
	if (paths.sep === "/" && value?.startsWith("/")) return path.posix.normalize(value);
	return filePath(value, cwd, true);
}

export function fileReadCommands(operand: SyntaxNode, raw: boolean, flow: Flow, env: Environment, cwd: string | undefined): ShellArgv[] {
	const binding = scalar(operand, flow, env);
	const directory = binding?.tempFileDirectory;
	const paths = directory ? [temporaryFileOperand(operand.text, directory)] :
		(binding?.values ?? [undefined]).map(value => readPath(value, cwd, env.site.pathApi) ?? { source: operand.text, unresolved: true as const });
	return paths.map(p => ["get-content", ...(raw ? ["-raw"] : []), "-literalpath", p]);
}
