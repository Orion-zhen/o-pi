import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../../src/harness/workspace/config/loader.ts";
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
	const draft = parseModuleDraft(content, defaults, validator);
	expect(draft.error).toBe("");
	expect(draft.value).toMatchObject({ network: { proxy: {
		...defaults.network.proxy, enabled: true, http_proxy: "http://127.0.0.1:7890",
	} } });
	const reset = applyEdits(content, modify(content, ["network", "proxy"], undefined, {}));
	expect(parseModuleDraft(reset, defaults, validator).value).toEqual(defaults);
	expect(parseModuleDraft("{}", defaults, validator).value).toEqual(defaults);
	expect(parseModuleDraft("", defaults, validator).state).toBe("invalid");
});

it("搜索引擎调整保留顺序，清空排除域名不会重新继承默认列表", () => {
	const websearch = { primary_providers: defaults.websearch.primary_providers.toReversed(), exclude_domains: [] };
	const draft = parseModuleDraft(JSON.stringify({ websearch }), defaults, validator);
	expect(draft.error).toBe("");
	expect(draft.value).toMatchObject({ websearch });
});

it("未完成的 JSONC 不伪装成默认配置", () => {
	const draft = parseModuleDraft('{"network":', defaults, validator);
	expect(draft.value).toBeUndefined();
	expect(draft.error).toContain("JSONC 错误");
});
