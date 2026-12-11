import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { lockSync } from "proper-lockfile";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import { isRecord, mergeConfigValues } from "../config/values.ts";
import { isToolModifier } from "../tool-defaults/selection.ts";

export type SessionConfigData = ReturnType<SettingsManager["getSettings"]>;

function lock(file: string) {
	for (let attempt = 1; ; attempt++) {
		try { return lockSync(file, { realpath: false }); }
		catch (error) {
			if (attempt >= 10 || !isRecord(error) || error.code !== "ELOCKED") throw error;
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
		}
	}
}

function parse(file: string): SessionConfigData {
	const content = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
	if (!content) return {};
	const value: unknown = JSON.parse(content);
	if (!isRecord(value)) throw new Error(`${file}: settings.json must be an object.`);
	if ("queueMode" in value && !("steeringMode" in value)) { value.steeringMode = value.queueMode; delete value.queueMode; }
	if (!("transport" in value) && typeof value.websockets === "boolean") { value.transport = value.websockets ? "websocket" : "sse"; delete value.websockets; }
	if (typeof value.showCacheMissNotices === "boolean") {
		const shown = value.showCacheMissNotices;
		value.notices = { cacheMisses: shown, cacheWarming: shown, compactionCosts: shown, reasoningDrops: shown, ...(isRecord(value.notices) && value.notices) };
	}
	delete value.showCacheMissNotices;
	if (isRecord(value.skills)) {
		if (value.skills.enableSkillCommands !== undefined && value.enableSkillCommands === undefined) value.enableSkillCommands = value.skills.enableSkillCommands;
		if (Array.isArray(value.skills.customDirectories) && value.skills.customDirectories.length) value.skills = value.skills.customDirectories;
		else delete value.skills;
	}
	if (isRecord(value.retry)) {
		const provider = isRecord(value.retry.provider) ? value.retry.provider : {};
		if (typeof value.retry.maxDelayMs === "number" && provider.maxRetryDelayMs == null) value.retry.provider = { ...provider, maxRetryDelayMs: value.retry.maxDelayMs };
		delete value.retry.maxDelayMs;
	}
	return value;
}

/** 不为只读访问创建文件。写入时在同一把锁内重读，只合并此次修改的字段。 */
export function readSettings(file: string, update?: (current: SessionConfigData) => void): SessionConfigData {
	if (update) mkdirSync(dirname(file), { recursive: true });
	else if (!existsSync(file)) return {};
	const release = lock(file);
	try {
		const current = existsSync(file) ? parse(file) : {};
		if (update) { update(current); writeFileSync(file, JSON.stringify(current, null, 2), "utf8"); }
		return current;
	} finally { release(); }
}

export function mergeSettings(user: SessionConfigData, project: SessionConfigData) {
	const result = mergeConfigValues(user, project) as SessionConfigData;
	if (Array.isArray(user.defaultTools) && Array.isArray(project.defaultTools) && project.defaultTools.every(isToolModifier)) result.defaultTools = [...user.defaultTools, ...project.defaultTools];
	return result;
}
