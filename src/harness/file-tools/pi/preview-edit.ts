import { generateDiffString } from "@earendil-works/pi-coding-agent";
import { FileSystemRuntime } from "../../filesystem/runtime.ts";
import { previewEdit } from "../edit/command.ts";
import type { EditParams } from "../edit/types.ts";
import { FileToolsConfigProvider } from "../config.ts";
import { fail, isFailed, mapFsError } from "../shared/result.ts";
import { isPlainRecord } from "./guards.ts";

/** 本地界面预览使用独立的只读调用，不更新会话观测。 */
export async function previewEditWorkspace(cwd: string, params: unknown) {
	if (!isEditPreviewParams(params)) return fail("INVALID_OPERATION", "edit preview input is incomplete.");
	const config = await new FileToolsConfigProvider().load(cwd);
	if (isFailed(config)) return config;
	const runtime = new FileSystemRuntime();
	try {
		const opened = await runtime.open({ cwd, policy: config.filesystem });
		if (!opened.ok) return mapFsError(opened.error);
		return await previewEdit(params, {
			filesystem: opened.value.filesystem, operation: opened.value.context, limits: config.limits, diff: generateDiffString,
		});
	} finally {
		runtime.dispose();
	}
}

function isEditPreviewParams(value: unknown): value is EditParams {
	if (!isPlainRecord(value) || typeof value["path"] !== "string" || !Array.isArray(value["edits"]) || value["edits"].length === 0) {
		return false;
	}
	return value["edits"].every((edit) => isPlainRecord(edit)
		&& typeof edit["old"] === "string"
		&& edit["old"].length > 0
		&& typeof edit["new"] === "string"
		&& (edit["replace_all"] === undefined || typeof edit["replace_all"] === "boolean"));
}
