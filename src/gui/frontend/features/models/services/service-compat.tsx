import type { ReactNode } from "react";
import type { SystemOneCompat } from "@earendil-works/pi-ai";
import { AnimatePresence } from "motion/react";
import { Reveal } from "@/ui/motion/animated.tsx";
import { Disclosure } from "@/ui/layout/disclosure.tsx";
import { IMAGE_INPUTS, MAX_TOKENS_FIELDS, THINKING_CONFIGS, THINKING_FORMATS } from "./compat-options.ts";
import type { ServiceCompatSettings } from "./compat-settings.ts";
import type { ChangeConfig } from "./service-draft.ts";
import { serviceFields, ServiceBoolean, ServiceChoice } from "./service-fields.tsx";
import { ServiceTemplateParams } from "./service-template-params.tsx";

interface CompatProps {
	settings: ServiceCompatSettings;
	disabled: boolean;
	change: ChangeConfig;
}

export function ClassifierCompat({ own, defaults, disabled, change }: {
	own: SystemOneCompat | undefined; defaults?: SystemOneCompat | undefined; disabled: boolean; change: ChangeConfig;
}) {
	const field = serviceFields(own ?? {}, defaults ?? {}, disabled, change, "compat");
	return <>
		<ServiceChoice label="图片输入格式" {...field("imageInput")} options={IMAGE_INPUTS} unsetLabel="自动识别" />
		<ServiceBoolean label="发送图片授权请求头" {...field("sendImageOptInHeader")} placeholder="自动识别" />
	</>;
}

export function ServiceThinkingFormat({ settings, disabled, change }: CompatProps) {
	const { api, own, defaults, templateKey } = settings;
	const field = serviceFields(own, defaults, disabled, change, "compat");
	return <>
		{api === "openai-completions" && <ServiceChoice label="思考格式" {...field("thinkingFormat")} options={THINKING_FORMATS} />}
		<AnimatePresence initial={false}>{templateKey && <Reveal key={templateKey} className="service-template-section">
			<ServiceTemplateParams label={templateKey} value={own[templateKey]} defaultValue={defaults[templateKey]}
				disabled={disabled} change={(path, value) => change(["compat", templateKey, ...path], value)} />
		</Reveal>}</AnimatePresence>
	</>;
}

export function ServiceCompat({ settings, reasoning, invalid, disabled, change, children }: {
	settings?: ServiceCompatSettings; reasoning?: boolean; invalid?: boolean; disabled: boolean; change: ChangeConfig; children?: ReactNode;
}) {
	const { api, capabilities } = settings ?? {};
	const gemini = api === "google-generative-ai" || api === "google-vertex";
	if (!children && !gemini && !capabilities) return null;
	const field = serviceFields(settings?.own ?? {}, settings?.defaults ?? {}, disabled, change, "compat");
	const completions = api === "openai-completions";
	const effortUnavailable = !capabilities?.usesEffortControl ? "当前模板不使用独立 reasoning_effort 参数。"
		: reasoning === false ? "开启思考能力后可配置此参数。" : undefined;
	return <Disclosure className="service-disclosure" summary={invalid ? "协议兼容（需修复）" : "协议兼容"} lazy>
		<div className="settings-fields">
			{children}
			{gemini && <>
				<ServiceChoice label="思考配置" {...field("thinkingConfig")} options={THINKING_CONFIGS} unsetLabel="自动识别" />
				<ServiceBoolean label="要求工具调用 ID" {...field("requiresToolCallId")} placeholder="自动识别" />
			</>}
			{capabilities && <>
				{completions && <ServiceChoice radio label="输出上限字段" {...field("maxTokensField")} options={MAX_TOKENS_FIELDS} />}
				<ServiceBoolean label="Developer 角色" {...field("supportsDeveloperRole")} placeholder="继承 SDK" />
				{completions && <ServiceBoolean label="服务端存储" {...field("supportsStore")} placeholder="继承 SDK" />}
				{completions && <ServiceBoolean label="独立 reasoning_effort 参数" {...field("supportsReasoningEffort")} unavailable={effortUnavailable} />}
			</>}
		</div>
	</Disclosure>;
}
