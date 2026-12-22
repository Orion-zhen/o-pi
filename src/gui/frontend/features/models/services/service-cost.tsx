import { createContext, useState } from "react";
import { AnimatePresence } from "motion/react";
import { SettingsNumber } from "@/forms/number.tsx";
import { SettingsChoice, SettingsRow } from "@/forms/settings-controls.tsx";
import { Reveal } from "@/ui/motion/animated.tsx";
import type { DraftDefinition } from "./model-settings.ts";
import type { ChangeConfig } from "./service-draft.ts";

export const CostResetContext = createContext(0);

const rates = [
	["input", "输入单价"], ["output", "输出单价"], ["cacheRead", "缓存读取单价"], ["cacheWrite", "缓存写入单价"],
] as const;
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
type RateKey = keyof typeof zeroCost;

export function ServiceCost({ cost, disabled, change }: {
	cost: DraftDefinition["cost"]; disabled: boolean; change: ChangeConfig;
}) {
	const advanced = cost?.tiers !== undefined || cost?.imageOutput !== undefined;
	const free = cost && !cost.tiers?.length && !cost.imageOutput && rates.every(([key]) => cost[key] === 0);
	// 只展开表单不写入配置，输入小数经过全零时也保持展开。
	const [manual, setManual] = useState(false);
	const selected = manual ? "manual" : !cost ? "unset" : free ? "free" : "manual";
	const options = [
		{ value: "unset", label: "未配置" },
		{ value: "manual", label: "手动填写" },
		{ value: "free", label: "免费" },
	] as const;
	function select(next: typeof options[number]["value"]) {
		setManual(next === "manual");
		if (next === "free") change(["cost"], zeroCost);
		if (next === "unset") change(["cost"], undefined);
	}
	function setRate(key: RateKey, value: number) {
		setManual(true);
		if (!cost) return change(["cost"], { ...zeroCost, [key]: value });
		change(["cost", key], value);
	}
	return <div className="settings-fields">
		<SettingsRow label="价格来源" layout="choice" description={advanced ? "阶梯或图片单价请在 models.json 中编辑。" : undefined}>
			<SettingsChoice label="价格来源" value={selected} options={options} disabled={disabled} change={select} />
		</SettingsRow>
		<AnimatePresence initial={false}>{selected === "manual" && <Reveal key="rates">
			{rates.map(([key, label]) => <SettingsRow key={key} label={label} disabled={disabled}
				reset={{ value: cost?.[key] ?? 0, defaultValue: 0, apply: () => setRate(key, 0) }}>
				<SettingsNumber label={label} value={cost?.[key] ?? 0} limits={{ minimum: 0 }} unit="$ / 1M Token"
					disabled={disabled} change={(next) => setRate(key, next)} />
			</SettingsRow>)}
		</Reveal>}</AnimatePresence>
	</div>;
}
