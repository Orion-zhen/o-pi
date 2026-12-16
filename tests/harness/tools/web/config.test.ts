import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultCookiePath, loadWebToolsConfig } from "../../../../src/harness/tools/web/config.ts";
import { useTestConfigs, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-web-config-");
const configFile = useTestConfigs();
async function save(config: unknown) {
	await writeFile(configFile("web-tools"), JSON.stringify(config));
}

describe("网页工具配置", () => {
	it("JSONC 稀疏覆盖保留默认值，域名规范化后仍检查冲突", async () => {
		const defaults = await loadWebToolsConfig();
		await writeFile(configFile("web-tools"), '{ // sparse\n"websearch":{"include_domains":["Docs.Example.com", "*.example.org"],},}');
		const config = await loadWebToolsConfig();
		expect(config.webfetch).toEqual(defaults.webfetch);
		expect(config.websearch.include_domains).toEqual(["docs.example.com", "example.org"]);
		await save({ websearch: { include_domains: ["example.org"], exclude_domains: ["*.example.org"] } });
		await expect(loadWebToolsConfig()).rejects.toThrow();
	});

	it("重排搜索顺序并禁用一个提供方，其余配置不变", async () => {
		const defaults = await loadWebToolsConfig();
		const order = defaults.websearch.primary_providers.toReversed();
		await save({ websearch: { primary_providers: order, exa_api: { enabled: false } } });
		const config = await loadWebToolsConfig();
		expect(config.websearch.primary_providers).toEqual(order);
		expect(config.websearch.exa_api).toEqual({ ...defaults.websearch.exa_api, enabled: false });
		expect(config.websearch.brave_api).toEqual(defaults.websearch.brave_api);
	});

	it("提供方可调整主辅角色，允许仅使用辅助组且限制独立覆盖", async () => {
		const { websearch } = await loadWebToolsConfig();
		const providers = [...websearch.primary_providers, ...websearch.auxiliary_providers];
		await save({ websearch: {
			primary_providers: [], auxiliary_providers: providers,
			default_results: 12, tinyfish: { max_results: 3 },
		} });
		const config = await loadWebToolsConfig();
		expect(config.websearch.primary_providers).toEqual([]);
		expect(config.websearch.auxiliary_providers).toEqual(providers);
		expect(config.websearch.default_results).toBe(12);
		expect(config.websearch.tinyfish.max_results).toBe(3);
		expect(config.websearch.brave_api.max_results).toBe(websearch.brave_api.max_results);
	});

	it("配置改坏后不沿用旧超时，修复后使用新值", async () => {
		await save({ webfetch: { timeout_seconds: 5 } });
		expect((await loadWebToolsConfig()).webfetch.timeout_seconds).toBe(5);
		await save({ webfetch: { timeout_seconds: 0 } });
		await expect(loadWebToolsConfig()).rejects.toMatchObject({ details: { layer: "user" } });
		await save({ webfetch: { timeout_seconds: 6 } });
		expect((await loadWebToolsConfig()).webfetch.timeout_seconds).toBe(6);
	});

	it.each(["遗漏", "重复"])("搜索分组不能%s分配提供方", async (kind) => {
		const { websearch } = await loadWebToolsConfig();
		const providers = [...websearch.primary_providers, ...websearch.auxiliary_providers];
		await save({ websearch: {
			primary_providers: providers.slice(1),
			auxiliary_providers: kind === "遗漏" ? [] : providers.slice(1, 2),
		} });
		await expect(loadWebToolsConfig()).rejects.toThrow("every provider exactly once");
	});

	it.each([
		{ enabled: true },
		{ enabled: true, http_proxy: "socks5://127.0.0.1:1080" },
		{ enabled: true, http_proxy: "http://127.0.0.1:0" },
		{ enabled: true, socks5_proxy: "socks5://127.0.0.1:65536" },
	])("拒绝不能使用的代理 %j", async (proxy) => {
		await save({ network: { proxy: { http_proxy: "", https_proxy: "", socks5_proxy: "", ...proxy } } });
		await expect(loadWebToolsConfig()).rejects.toThrow();
	});

	it("从当前 Pi 配置目录读取用户配置和 cookies", async () => {
		const profile = path.join(temp.path, "profile");
		process.env.PI_CODING_AGENT_DIR = profile;
		await mkdir(path.join(profile, "configs"), { recursive: true });
		await writeFile(path.join(profile, "configs", "web-tools.jsonc"), JSON.stringify({ websearch: { default_results: 3 } }));
		expect((await loadWebToolsConfig()).websearch.default_results).toBe(3);
		expect(defaultCookiePath()).toBe(path.join(profile, "cookies.txt"));
	});

	it("显式代理和 fake-IP 配置可用", async () => {
		const network = {
			proxy: { enabled: true, http_proxy: "http://127.0.0.1:7890", socks5_proxy: "socks5://127.0.0.1:7891" },
			fake_ip_ranges: ["198.18.0.0/16"],
		};
		await save({ network });
		expect((await loadWebToolsConfig()).network).toMatchObject(network);
	});

	it("不允许将私网网段配置为 fake-IP 例外", async () => {
		await save({ network: { fake_ip_ranges: ["10.0.0.0/8"] } });
		await expect(loadWebToolsConfig()).rejects.toThrow();
	});

	it.each(["file:///tmp/search", "http://localhost:3000/mcp", "http://192.168.1.1/mcp", "https://user:pass@example.com/mcp"])(
		"搜索端点拒绝非 HTTP、私网和带凭据的 URL %s", async (endpoint) => {
			await save({ websearch: { exa_api: { endpoint } } });
			await expect(loadWebToolsConfig()).rejects.toThrow();
		},
	);
});
