import { useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import guiSchema from "../../../../../configs/schemas/gui.schema.json" with { type: "json" };
import { materialRegions, type GuiMaterials, type GuiPreferences, type MaterialRegion, type MaterialSurface } from "../../../../protocol/config/preferences.ts";
import { previewMaterials } from "@/ui/theme/materials.ts";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Switch } from "@/ui/controls/switch.tsx";
import { SettingsNumber } from "@/forms/number.tsx";
import { SettingsDisclosure, SettingsRow, SettingsSection } from "@/forms/settings-controls.tsx";
import "./material-settings.css";

export type MaterialPreferencePath = ["materials", "enabled" | "desktop"] | ["materials", MaterialRegion, keyof MaterialSurface];
const regions = {
	canvas: { label: "内容画布", surface: "--canvas", filter: "--canvas-filter" },
	sidebar: { label: "左侧栏", surface: "--glass", filter: "--sidebar-filter" },
	toolbar: { label: "顶栏", surface: "--toolbar", filter: "--toolbar-filter" },
	inspector: { label: "会话信息栏", surface: "--inspector", filter: "--inspector-filter" },
	composer: { label: "输入器", surface: "--composer", filter: "--composer-filter" },
	floating: { label: "菜单与浮层", surface: "--popover", filter: "--glass-filter" },
	dialog: { label: "弹窗", surface: "--dialog", filter: "--dialog-filter" },
	overlay: { label: "弹窗遮罩", surface: "--overlay", filter: "--overlay-filter" },
} satisfies Record<MaterialRegion, { label: string; surface: string; filter: string }>;

const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");
function subscribeTheme(change: () => void): () => void {
	darkScheme.addEventListener("change", change);
	return () => darkScheme.removeEventListener("change", change);
}
const systemDark = () => darkScheme.matches;
const noSubscription = () => () => {};

interface MaterialProps {
	value: GuiMaterials; defaults: GuiMaterials; theme: GuiPreferences["theme"]; disabled: boolean;
	change: (path: MaterialPreferencePath, value: number | boolean | undefined) => void;
	reset: (region: MaterialRegion, keys: readonly (keyof MaterialSurface)[]) => void;
}

export function MaterialSettings(props: MaterialProps) {
	const { value, defaults, disabled, change } = props;
	const blocked = disabled || !value.enabled;
	useLayoutEffect(() => previewMaterials(value), [value]);
	return <SettingsSection title="界面材质">
		<div className="settings-fields">
			{([["enabled", "磨砂材质"], ["desktop", "桌面背景透明"]] as const).map(([key, label]) =>
				<SettingsRow key={key} label={label} disabled={disabled} reset={{ value: value[key], defaultValue: defaults[key], apply: () => change(["materials", key], undefined) }}>
					<Switch aria-label={label} checked={value[key]} disabled={key === "desktop" ? blocked : disabled} onCheckedChange={checked => change(["materials", key], checked)} />
				</SettingsRow>)}
		</div>
		<SettingsDisclosure title="分区调整" lazy><MaterialDetails {...props} disabled={blocked} /></SettingsDisclosure>
	</SettingsSection>;
}

function MaterialDetails({ value, defaults, theme, disabled, change, reset }: MaterialProps) {
	const prefersDark = useSyncExternalStore(theme === "system" ? subscribeTheme : noSubscription, systemDark);
	const dark = theme === "dark" || (theme === "system" && prefersDark);
	const parameters = [
		{ key: dark ? "dark_opacity" : "opacity", label: "不透明度", unit: "%" },
		{ key: "blur", label: "模糊", unit: "px" },
		{ key: "saturation", label: "饱和度", unit: "%" },
	] as const;
	const [hovered, setHovered] = useState<MaterialRegion>();
	const [focused, setFocused] = useState<MaterialRegion>();
	const active = focused ?? hovered;
	return <div className="material-detail-layout">
		<MaterialPreview active={active} />
		<div className="material-editor"><table className="material-table" aria-label="材质区域设置">
			<thead><tr><th scope="col">区域</th>{parameters.map(({ label }) => <th key={label} scope="col">{label}</th>)}</tr></thead>
			{[materialRegions.slice(0, 5), materialRegions.slice(5)].map((group, index) => <tbody key={index}>
				{group.map((region) => <tr key={region} data-active={active === region}
					onPointerEnter={() => setHovered(region)} onPointerLeave={() => setHovered(undefined)}
					onFocusCapture={() => setFocused(region)} onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined); }}>
					<th scope="row"><div className="material-region-label">{regions[region].label}
						{parameters.some(({ key }) => value[region][key] !== defaults[region][key])
							&& <IconButton size="icon-sm" label={`重置${regions[region].label}材质`} tooltip="恢复默认" disabled={disabled}
								onClick={() => reset(region, parameters.map(({ key }) => key))}><RotateCcw /></IconButton>}
					</div></th>
					{parameters.map(({ key, label, unit }) => <td key={key} data-label={label}>
						<SettingsNumber limits={guiSchema.$defs.materialSurface.properties[key]} sliderStep={0.1} label={`${regions[region].label}${label}`}
							value={value[region][key]} unit={unit} disabled={disabled}
							change={(next) => change(["materials", region, key], next === defaults[region][key] ? undefined : next)} />
					</td>)}
				</tr>)}
			</tbody>)}
		</table></div>
	</div>;
}

function MaterialPreview({ active }: { active: MaterialRegion | undefined }) {
	const surface = (region: MaterialRegion, children?: ReactNode) => <div className={`material-preview-surface material-preview-${region}`} data-active={active === region}
		style={{ background: `var(${regions[region].surface})`, backdropFilter: `var(${regions[region].filter})` }}>
		<span>{regions[region].label}</span>{children}
	</div>;
	const lines = <div className="material-preview-lines"><i /><i /></div>;
	return <div className="material-preview" role="img" aria-label={`界面材质预览${active ? `：${regions[active].label}` : ""}`}>
		<div className="material-preview-window" aria-hidden="true">
			{surface("sidebar", <div className="material-preview-lines"><i /><i /><i /></div>)}
			{surface("toolbar")}
			{surface("canvas", <>{lines}{surface("composer")}</>)}
			{surface("inspector", lines)}
			{active === "floating" && surface("floating", lines)}
			{(active === "dialog" || active === "overlay") && <>{surface("overlay")}{surface("dialog", lines)}</>}
		</div>
	</div>;
}
