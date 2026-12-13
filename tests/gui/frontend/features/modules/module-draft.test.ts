import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../../src/harness/config/loader.ts";
import type { WebToolsConfig } from "../../../../../src/harness/tools/web/config-types.ts";
import { compile } from "@earendil-works/pi-schema";
import schema from "../../../../../agent/schemas/web-tools.schema.json" with { type: "json" };
import { applyEdits, modify } from "jsonc-parser";
import { expect, it } from "vitest";
import { parseModuleDraft } from "../../../../../src/gui/frontend/features/modules/module-draft.ts";

const validator = compile(schema);
const defaults = readDefaultJsoncConfigSync<WebToolsConfig & Record<string, unknown>>(CONFIG_DEFINITIONS.webTools);

it("网络设置继承未修改的代理字段，表单重置后恢复默认", () => {
	const content = '// 自定义代理\n{"network":{"proxy":{"enabled":true,"http_proxy":"http://127.0.0.1:7890"}}}';
	const draft = parseModuleDraft("webTools", content, defaults, validator);
	expect(draft.error).toBe("");
	expect(draft.value).toMatchObject({ network: { proxy: {
		...defaults.network.proxy, enabled: true, http_proxy: "http://127.0.0.1:7890",
	} } });
	const reset = applyEdits(content, modify(content, ["network", "proxy"], undefined, {}));
	expect(parseModuleDraft("webTools", reset, defaults, validator).value).toEqual(defaults);
	expect(parseModuleDraft("webTools", "{}", defaults, validator).value).toEqual(defaults);
	expect(parseModuleDraft("webTools", "", defaults, validator).state).toBe("invalid");
});

it("搜索引擎调整保留顺序，清空排除域名不会重新继承默认列表", () => {
	const websearch = { primary_providers: defaults.websearch.primary_providers.toReversed(), include_domains: ["Example.org"], exclude_domains: [] };
	const draft = parseModuleDraft("webTools", JSON.stringify({ websearch }), defaults, validator);
	expect(draft.error).toBe("");
	expect(draft.value).toMatchObject({ websearch });
});

it("搜索分组与另一组的默认值合并后不能遗漏或重复，草稿保留待修复的配置", () => {
	const { primary_providers, auxiliary_providers } = defaults.websearch;
	for (const order of [primary_providers.slice(1), [...primary_providers.slice(1), auxiliary_providers[0]]]) {
		const websearch = { primary_providers: order };
		const draft = parseModuleDraft("webTools", JSON.stringify({ websearch }), defaults, validator);
		expect(draft.error).toContain("搜索引擎分组无效");
		expect(draft.value).toMatchObject({ websearch: { ...websearch, auxiliary_providers } });
	}
});

it("按规范化后的域名检查冲突，保留草稿中的原值", () => {
	const websearch = { include_domains: ["Example.org"], exclude_domains: ["*.example.org"] };
	const draft = parseModuleDraft("webTools", JSON.stringify({ websearch }), defaults, validator);
	expect(draft.error).toContain("包含域名和排除域名不能重叠");
	expect(draft.value).toMatchObject({ websearch });
});

it("未完成的 JSONC 不伪装成默认配置", () => {
	const draft = parseModuleDraft("webTools", '{"network":', defaults, validator);
	expect(draft.value).toBeUndefined();
	expect(draft.error).toContain("JSONC 错误");
});

it("非对象不能进入表单，字段类型错误时保留草稿供修复", () => {
	const array = parseModuleDraft("webTools", "[]", defaults, validator);
	expect(array).toMatchObject({ state: "invalid", value: undefined });
	const draft = parseModuleDraft("webTools", '{"websearch":{"primary_providers":null}}', defaults, validator);
	expect(draft).toMatchObject({ state: "parsed", schemaValid: false, value: { websearch: { primary_providers: null } } });
	expect(draft.error).toContain("schema");
});
