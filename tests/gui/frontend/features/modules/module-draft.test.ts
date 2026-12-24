import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../../src/harness/config/loader.ts";
import type { WebToolsConfig } from "../../../../../src/harness/tools/web/config-types.ts";
import { compile } from "@earendil-works/pi-schema";
import schema from "../../../../../configs/schemas/web-tools.schema.json" with { type: "json" };
import { expect, it } from "vitest";
import { parseModuleDraft } from "../../../../../src/gui/frontend/features/modules/module-draft.ts";

const validator = compile(schema);
const defaults = readDefaultJsoncConfigSync<WebToolsConfig & Record<string, unknown>>(CONFIG_DEFINITIONS.webTools);

it("代理配置继承未修改的字段并保留自定义地址", () => {
	const content = '// 自定义代理\n{"network":{"proxy":{"enabled":true,"http_proxy":"http://127.0.0.1:7890"}}}';
	const draft = parseModuleDraft("webTools", content, defaults, validator);
	expect(draft.error).toBe("");
	expect(draft.value).toMatchObject({ network: { proxy: {
		...defaults.network.proxy, enabled: true, http_proxy: "http://127.0.0.1:7890",
	} } });
});

it("搜索引擎调整保留顺序，清空排除域名不会重新继承默认列表", () => {
	const websearch = { primary_providers: defaults.websearch.primary_providers.toReversed(), include_domains: ["Example.org"], exclude_domains: [] };
	const draft = parseModuleDraft("webTools", JSON.stringify({ websearch }), defaults, validator);
	expect(draft.error).toBe("");
	expect(draft.value).toMatchObject({ websearch });
});

it("主搜索分组与默认辅助组重复时保留待修复的配置", () => {
	const { primary_providers, auxiliary_providers } = defaults.websearch;
	const websearch = { primary_providers: [...primary_providers.slice(1), auxiliary_providers[0]] };
	const draft = parseModuleDraft("webTools", JSON.stringify({ websearch }), defaults, validator);
	expect(draft.error).toContain("搜索引擎分组无效");
	expect(draft.value).toMatchObject({ websearch: { ...websearch, auxiliary_providers } });
});

it("按规范化后的域名检查冲突，保留草稿中的原值", () => {
	const websearch = { include_domains: ["Example.org"], exclude_domains: ["*.example.org"] };
	const draft = parseModuleDraft("webTools", JSON.stringify({ websearch }), defaults, validator);
	expect(draft.error).toContain("包含域名和排除域名不能重叠");
	expect(draft.value).toMatchObject({ websearch });
});

it.each([['{"network":', "JSONC 错误"], ["[]", "必须是有效对象"]])("损坏配置 %s 不回退到默认值", (content, message) => {
	const draft = parseModuleDraft("webTools", content, defaults, validator);
	expect(draft.value).toBeUndefined();
	expect(draft.error).toContain(message);
});

it("搜索分组类型错误时提示字段并保留原值", () => {
	const draft = parseModuleDraft("webTools", '{"websearch":{"primary_providers":null}}', defaults, validator);
	expect(draft.value).toMatchObject({ websearch: { primary_providers: null } });
	expect(draft.error).toContain("primary_providers");
});
