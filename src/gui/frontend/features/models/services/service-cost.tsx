import { createContext, useState } from "react";
import { AnimatePresence } from "motion/react";
import { equalConfigValues } from "../../../../../harness/config/values.ts";
import { SettingsNumber } from "@/forms/number.tsx";
import { SettingsChoice, SettingsRow } from "@/forms/settings-controls.tsx";
import { Reveal } from "@/ui/motion/animated.tsx";
import type { ModelSettings } from "./model-settings.ts";
import type { ChangeConfig } from "./service-draft.ts";

export const CostResetContext = createContext(0);

const rates = [
	["input", "输入单价"], ["output", "输出单价"], ["cacheRead", "缓存读取单价"], ["cacheWrite", "缓存写入单价"],
] as const;
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
type RateKey = keyof typeof zeroCost;
// 覆盖按字段继承，免费预设必须同时关闭目录模型的阶梯和图片定价。
const freeOverride = { ...zeroCost, tiers: [], imageOutput: 0 };

export function ServiceCost({ model, disabled, change }: {
	model: ModelSettings; disabled: boolean; change: ChangeConfig;
}) {
	const override = model.kind === "override";
	const { cost = {} } = model.configured;
	const defaults = override ? model.definition?.configured.cost : zeroCost;
	// 本地模型缺省单价显示为零，重置覆盖时只比较实际继承的配置。
	const local = !override || model.definition !== undefined;
	const fieldCount = Object.keys(cost).length;
	const preset = override && equalConfigValues(cost, freeOverride);
	const effective = { ...defaults, ...cost };
	const advanced = !preset && (effective.tiers !== undefined || effective.imageOutput !== undefined);
	const free = preset || (local && !effective.tiers?.length && !effective.imageOutput
		&& rates.every(([key]) => cost[key] === 0));
	// 只展开表单不写入配置，输入小数经过全零时也保持展开。
	const [manual, setManual] = useState(false);
	const selected = manual ? "manual" : fieldCount === 0 ? "unset" : free ? "free" : "manual";
	const options = [
		{ value: "unset", label: override ? "继承" : "未配置" },
		{ value: "manual", label: "手动填写" },
		{ value: "free", label: "免费" },
	] as const;
	function select(next: typeof options[number]["value"]) {
		setManual(next === "manual");
		if (next === "free") change(["cost"], override ? freeOverride : zeroCost);
		if (next === "unset") change(["cost"], undefined);
	}
	function setRate(key: RateKey, value: number | undefined) {
		if (value === undefined && fieldCount === 1) return select("unset");
		setManual(true);
		// 离开免费预设不能残留 imageOutput: 0，否则 SDK 可能按零价计算全部输出。
		if (preset || (!override && fieldCount === 0)) return change(["cost"], { ...zeroCost, [key]: value });
		change(["cost", key], value);
	}
	return <div className="settings-fields">
		<SettingsRow label="价格来源" layout="choice" description={advanced ? "阶梯或图片单价请在 models.json 中编辑。" : undefined}>
			<SettingsChoice label="价格来源" value={selected} options={options} disabled={disabled} change={select} />
		</SettingsRow>
		<AnimatePresence initial={false}>{selected === "manual" && <Reveal key="rates">
			{rates.map(([key, label]) => <SettingsRow key={key} label={label} disabled={disabled}
				reset={{ value: effective[key], defaultValue: defaults?.[key], apply: () => setRate(key, override ? undefined : 0) }}>
				<SettingsNumber label={label} value={effective[key] ?? (local ? 0 : undefined)} limits={{ minimum: 0 }} unit="$ / 1M Token"
					disabled={disabled} change={(next) => setRate(key, next)} />
			</SettingsRow>)}
		</Reveal>}</AnimatePresence>
	</div>;
}
