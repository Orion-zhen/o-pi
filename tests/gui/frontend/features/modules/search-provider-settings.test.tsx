import { parse } from "jsonc-parser";
import { expect, it, vi } from "vitest";
import type { ConfigCommand } from "../../../../../src/gui/frontend/connection/connection.ts";
import { ModuleSettings } from "../../../../../src/gui/frontend/features/modules/module-settings.tsx";
import { moduleProps } from "../../forms/config-fixture.tsx";
import { button, click } from "../../forms/form-fixture.ts";
import { renderSettings, saveConfig } from "../../forms/settings-fixture.tsx";

it("展开 Exa 才检查密钥，重置后保存不改动其他引擎", async () => {
	const websearch = { exa_api: { api_key: "$MISSING", max_results: 3 }, brave_api: { api_key: "$BRAVE" } };
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	const { query, ...props } = moduleProps("webTools", JSON.stringify({ websearch }), send);
	const available = vi.fn(async (config: string) => config !== "$MISSING");
	await renderSettings(<ModuleSettings {...props} query={request => request.query === "searchApiKeyAvailable" ? available(request.config) : query(request)} />);
	const missing = () => [...document.querySelectorAll('[role="status"]')].some(status =>
		!status.closest('[aria-hidden="true"]') && status.textContent === "读取失败");
	expect(available).not.toHaveBeenCalled();
	await click(button("编辑 Exa"));
	expect(missing()).toBe(true);
	await click(button("重置API Key"));
	expect(missing()).toBe(false);
	const { content } = await saveConfig(send, "saveModuleConfig");
	expect(parse(content)).toEqual({ websearch: { exa_api: { max_results: 3 }, brave_api: websearch.brave_api } });
});
