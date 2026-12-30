import path from "node:path";
import type { ShellApprovalRequest, ShellArg, ShellArgv, ShellUnit } from "../types.ts";
import { rulePath } from "../request/path.ts";
import { interpretCommand, type CommandView } from "./command-syntax.ts";
import type { CommandPath } from "./path-match.ts";
import { scriptFact } from "./script-input.ts";
import { containsSecret, sensitiveValues } from "./sensitive.ts";

function filePaths(args: readonly ShellArg[], directories: string[], paths: typeof path.posix, home: string | undefined) {
	const files: CommandPath[] = [];
	function add(file: string) {
		if (file.startsWith("skill://")) files.push(file);
		else if (home && /^~[/\\]/u.test(file)) files.push(rulePath(paths.join(home, file.slice(2)), paths));
		else if (paths.isAbsolute(file)) files.push(rulePath(paths.normalize(file), paths));
		else for (const dir of directories) files.push(rulePath(paths.resolve(dir, file), paths));
	}
	for (const arg of args) {
		if (typeof arg === "string") add(arg);
		else if (arg.generatedFile) files.push(arg.generatedFile);
		else if (arg.guidPrefix) files.push({ guidPrefix: arg.guidPrefix });
		else arg.elements?.forEach(add);
	}
	return files;
}

function uploadsSecret(stages: CommandView[][], secrets: string[]) {
	let sensitive = false;
	for (const stage of stages) {
		if (sensitive && stage.some(view => view.transfer?.readsStdin)) return true;
		sensitive ||= stage.some(({ argv: [program, ...args] }) => /^(?:echo|printf|write-output)$/iu.test(program)
			&& args.some(arg => containsSecret(arg, secrets)));
	}
	return false;
}

export function analyzeShell(request: ShellApprovalRequest, windows: boolean) {
	const paths = windows ? path.win32 : path.posix;
	const home = request.tool === "powershell" ? request.homeDirectory : undefined;
	const secrets = sensitiveValues(request.detail.environment);
	const analysis = new Map<string, Set<ShellUnit>>();
	function record(fact: string, unit: ShellUnit) {
		analysis.getOrInsertComputed(fact, () => new Set()).add(unit);
	}
	const byArgs = new Map<ShellArgv, CommandView>();
	const commands = request.units.flatMap(unit => {
		if (unit.analysisFact) record(unit.analysisFact, unit);
		if (!unit.commands) return [];
		const views = unit.commands.map(argv => {
			const view = interpretCommand(argv, args => filePaths(args, unit.directories, paths, home));
			byArgs.set(argv, view);
			const script = scriptFact(view.input);
			if (script) record(script, unit);
			if (view.transfer?.payloads.some(arg => containsSecret(arg, secrets))) record("credential.upload", unit);
			return view;
		});
		return [{ unit, views }];
	});
	const pipelines = request.pipelines.map(({ unit, stages }) => {
		// 管道阶段直接引用已登记命令单元的 argv。
		const views = stages.map(stage => stage.map(argv => byArgs.get(argv) as CommandView));
		if (uploadsSecret(views, secrets)) record("credential.upload", unit);
		return { unit, stages: views };
	});
	return { analysis, commands, pipelines };
}
