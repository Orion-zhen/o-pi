import { SettingsSection } from "@/forms/settings-controls.tsx";
import { Disclosure } from "@/ui/layout/disclosure.tsx";
import icon from "../../../../../assets/icons/icon-macos.svg";

declare const __OPI_BUILD__: ReturnType<typeof import("../../../../../scripts/build/info.ts").buildInfo>;

function dependencyRow({ name, version }: typeof __OPI_BUILD__.dependencies[number]) {
	return <div className="preference-row" key={name}>
		<dt><code>{name}</code></dt><dd><code>{version}</code></dd>
	</div>;
}

export function About() {
	const { commit, builtAt, dependencies } = __OPI_BUILD__;
	const time = new Date(builtAt).toLocaleString("zh-CN", { dateStyle: "long", timeStyle: "medium", hourCycle: "h23" });
	const sdk = [];
	const others = [];
	for (const dependency of dependencies) {
		if (dependency.name.startsWith("@earendil-works/pi-")) sdk.push(dependency);
		else others.push(dependency);
	}
	return <>
		<header className="about-identity">
			<img src={icon} alt="" />
			<h2>opi</h2>
		</header>
		<SettingsSection title="构建信息">
			<dl className="settings-fields about-details">
				<div className="preference-row"><dt>Commit ID</dt><dd className="break-all text-balance"><code>{commit ?? "未知"}</code></dd></div>
				<div className="preference-row"><dt>构建时间</dt><dd><time dateTime={builtAt}>{time}</time></dd></div>
			</dl>
		</SettingsSection>
		<SettingsSection title="Pi SDK">
			<dl className="settings-fields about-details">{sdk.map(dependencyRow)}</dl>
		</SettingsSection>
		<Disclosure className="settings-disclosure" lazy summary={<span className="about-dependencies">
			其他依赖<span>{others.length} 项</span>
		</span>}>
			<dl className="settings-disclosure-body about-details">{others.map(dependencyRow)}</dl>
		</Disclosure>
	</>;
}
