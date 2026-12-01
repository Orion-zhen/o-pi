import { Check } from "typebox/value";
import { FileSystemRuntime } from "../../filesystem/runtime.ts";
import { previewEdit } from "../edit/command.ts";
import { editParameters } from "../edit/schema.ts";
import { FileToolsConfigProvider } from "../config.ts";
import { fail, isFailed, mapFsError } from "../shared/result.ts";

/** 本地界面预览使用独立的只读调用，不更新会话观测。 */
export async function previewEditWorkspace(cwd: string, params: unknown) {
	if (!Check(editParameters, params)) return fail("INVALID_OPERATION", "Invalid edit arguments.");
	const config = await new FileToolsConfigProvider().load(cwd);
	if (isFailed(config)) return config;
	const runtime = new FileSystemRuntime();
	try {
		const opened = await runtime.open({ cwd, policy: config.filesystem });
		if (!opened.ok) return mapFsError(opened.error);
		return await previewEdit(params, {
			filesystem: opened.value.filesystem, limits: config.limits,
		});
	} finally {
		runtime.dispose();
	}
}
