import type { PowerShellRedirectTarget } from "../../../../platform/syntax-tree/powershell.ts";
import type { ShellUnit, ShellPipeline } from "../../types.ts";
import { rulePath } from "../path.ts";
import { directoryVariableSuffix, pidRedirectName } from "./state/interpolation.ts";
import { unwrap } from "./state/values.ts";
import { temporaryFileTarget } from "./data/temp-file.ts";
import { wordValues } from "./commands.ts";
import { temporaryFileVariable, type Environment, type Flow } from "./state/flow.ts";
import { CHOICE_LIMIT, filePath, IncompletePowerShellAnalysis, relativeFileSuffix, unknownFileDirectory, type Location } from "./state/locations.ts";

interface Input { code: string; flow: Flow; depth: number }
export type ScriptInput = Input & { kind: "final-script" | "script" };
export type AnalysisInput = ScriptInput | (Input & { kind: "redirect"; source: string });
export const INPUT_LIMIT = 32;
export interface AnalysisState {
	units: ShellUnit[];
	pipelines: ShellPipeline[];
	unitLimit: number;
	pending: AnalysisInput[];
	display: string;
	env: Environment;
}

export function pushUnit(state: AnalysisState, unit: ShellUnit): void {
	if (state.units.length >= state.unitLimit) throw new IncompletePowerShellAnalysis();
	state.units.push(unit);
}

export function writeRedirect(word: PowerShellRedirectTarget, flow: Flow, depth: number, state: AnalysisState): void {
	const { site } = state.env;
	const expr = word.value === undefined && word.expression && !flow.uncertain ? unwrap(word.expression) : undefined;
	const directory = expr && temporaryFileVariable(expr.text, flow)?.tempFileDirectory;
	if (directory) {
		pushUnit(state, { action: "write_redirect", target: temporaryFileTarget(directory), remember: false,
			...(!depth && { source: word.source, effect_scope: "temporary" }) });
		return;
	}
	const pid = expr && pidRedirectName(expr, flow, state.env);
	const values = pid?.paths ?? wordValues(word, flow, state.env);
	const allowSuffix = !pid && !flow.uncertain && site.pathApi.sep === "\\";
	const variableSuffix = allowSuffix && expr && values.includes(undefined) ? directoryVariableSuffix(expr, flow) : undefined;
	function resolve(value: string | undefined, cwd: Location[0]): ShellUnit["target"] | undefined {
		const path = word.value?.startsWith("skill://") ? word.value : filePath(value, cwd);
		if (path === undefined) {
			const suffix = value === undefined ? variableSuffix : allowSuffix && cwd === unknownFileDirectory ? relativeFileSuffix(value) : undefined;
			return suffix ? { kind: "path-suffix", value: suffix } : undefined;
		}
		if (!pid) return { kind: "path", value: path };
		const directory = rulePath(site.pathApi.dirname(path), site.pathApi);
		// UNC 共享名属于路径根，不是文件名。
		if (directory.includes("<number>")) return;
		return { kind: "path", value: path, shape: { directory, name: pid.numericName } };
	}
	const unique = new Map<string | undefined, ShellUnit["target"] | undefined>();
	for (const value of values) for (const [cwd] of flow.positions) {
		const target = resolve(value, cwd);
		unique.set(target && `${target.kind}\0${target.value}`, target);
		if (unique.size > CHOICE_LIMIT) throw new IncompletePowerShellAnalysis();
	}
	const targets = [...unique.values()];
	const temporary = depth === 0 && !flow.uncertain && targets.every(t => t?.kind === "path" && site.isTemporaryPath(t.value));
	for (const target of targets) {
		pushUnit(state, { action: "write_redirect", ...(depth === 0 && { source: word.source }), remember: false,
			...(target === undefined ? { target: { kind: "command", value: word.source }, analysisFact: "shell.run-opaque-input", analysisNote: "Unresolved redirection target." }
				: { target }), ...(temporary && { effect_scope: "temporary" }) });
	}
}
