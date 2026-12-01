import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { loadLspConfig } from "../../../src/harness/lsp/config/loader.ts";
import { LspManager } from "../../../src/harness/lsp/manager/manager.ts";
import { LspServerRegistry } from "../../../src/harness/lsp/config/registry.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-lsp-config-");
preserveEnv("HOME", "USERPROFILE", "PI_LSP_CONFIG", "PI_LSP_PROJECT_CONFIG", "PI_LSP_PROJECT_ROOT");

async function load(value: unknown) {
	const file = path.join(temp.path, "lsp.jsonc");
	process.env.PI_LSP_CONFIG = file;
	await writeFile(file, typeof value === "string" ? value : JSON.stringify(value));
	return loadLspConfig(temp.path);
}
const server = { command: ["demo", "--stdio"], languages: { demo: "*.demo" } };

it("默认配置能按实际文件名路由，而不锁定全部默认字段", async () => {
	process.env.PI_LSP_CONFIG = path.join(temp.path, "missing.jsonc");
	const loaded = await loadLspConfig(temp.path);
	const registry = new LspServerRegistry(loaded);
	for (const [file, language] of [
		["main.ts", "typescript"], ["web/index.html", "html"], ["package.json", "json"],
		[".eslintrc", "jsonc"], ["styles/theme.scss", "scss"], ["App.java", "java"], ["Cargo.lock", "toml"],
	] as const) expect(registry.route(file)?.languageId).toBe(language);
});

it("用户配置替换默认服务，项目配置合并覆盖并保留未覆盖字段", async () => {
	await load({ request_timeout_ms: 700, diagnostics: { settle_ms: 30 }, servers: {
		demo: {
			...server,
			settings: { lint: { enabled: true, rules: ["old"] }, format: true },
			init: ["strict", { feature: true }],
		},
	} });
	const project = path.join(temp.path, ".pi", "configs", "lsp.jsonc");
	await mkdir(path.dirname(project), { recursive: true });
	await writeFile(project, JSON.stringify({
		request_timeout_ms: 900, diagnostics: { min_severity: "error" },
		servers: { demo: { settings: { lint: { rules: ["new"] }, format: null }, languages: { demo: ["*.demo", "*.demo2"] } } },
	}));
	const config = (await loadLspConfig(temp.path)).config;
	expect(config.request_timeout_ms).toBe(900);
	expect(config.diagnostics).toMatchObject({ settle_ms: 30, min_severity: "error" });
	expect(config.servers).toEqual([expect.objectContaining({
		id: "demo", transport: { type: "stdio", command: "demo", args: ["--stdio"] },
		settings: { lint: { enabled: true, rules: ["new"] }, format: null },
		initializationOptions: ["strict", { feature: true }],
		routes: [{ languageId: "demo", selectors: ["*.demo", "*.demo2"] }],
	})]);
});

it("读取带 BOM、注释和尾随逗号的稀疏配置，展开排除路径", async () => {
	setTestHome(temp.path);
	const { config } = await load('\uFEFF{ // local settings\n "exclude_paths": ["~", "~/demo"], "request_timeout_ms": 700, }');
	expect(config.request_timeout_ms).toBe(700);
	const manager = new LspManager();
	expect((await manager.status(temp.path)).enabled).toBe(false);
	expect((await manager.status(path.join(temp.path, "demo"))).enabled).toBe(false);
});

it("本地按当前工作区排除相对路径，SSH 配置只从宿主读取用户层和默认层", async () => {
	const root = temp.path;
	const project = path.join(root, ".pi", "configs", "lsp.jsonc");
	await mkdir(path.dirname(project), { recursive: true });
	await writeFile(project, JSON.stringify({ request_timeout_ms: 900 }));
	process.env.PI_LSP_PROJECT_CONFIG = project;
	const { config: local } = await load({ exclude_paths: [".", "sub", "~/demo"], request_timeout_ms: 700 });
	expect((await new LspManager().status(root)).enabled).toBe(false);
	expect(local.request_timeout_ms).toBe(900);
	const { config } = await loadLspConfig();
	expect(config.exclude_paths).toEqual([".", "sub", "~/demo"]);
	expect(config.request_timeout_ms).toBe(700);
});

it("路径选择、候补服务、禁用服务和大小写均影响路由", async () => {
	const loaded = await load({ servers: {
		compose: { ...server, languages: { dockercompose: "{compose,docker-compose}{,.override}.{yaml,yml}" } },
		yaml: { ...server, fallback: true, languages: { yaml: "*.{yaml,yml}" } },
		deploy: { ...server, languages: { deploy: ["deploy/**/*.config"] } },
		clangd: { ...server, languages: { c: "*.c", cpp: "*.C" } },
		disabled: { ...server, enabled: false, languages: { disabled: "*" } },
	} });
	const registry = new LspServerRegistry(loaded);
	for (const [file, language] of [
		["nested/compose.yaml", "dockercompose"], ["nested/service.yml", "yaml"],
		["deploy/prod/app.config", "deploy"], ["main.c", "c"], ["main.C", "cpp"],
		["other/prod/app.config", undefined], ["README.md", undefined],
	] as const) expect(registry.route(file)?.languageId).toBe(language);
});

it("本地和远端的项目配置根值都必须是对象，错误指向项目文件", async () => {
	process.env.PI_LSP_CONFIG = path.join(temp.path, "missing.jsonc");
	const project = path.join(temp.path, "project.jsonc");
	process.env.PI_LSP_PROJECT_CONFIG = project;
	await writeFile(project, "null");
	const error = { name: "ConfigError", details: { layer: "project", path: project } };
	await expect(new LspManager().status(temp.path)).resolves.toMatchObject({ enabled: false, config_path: project });
	await expect(loadLspConfig(temp.path)).rejects.toMatchObject(error);
	await expect(loadLspConfig(async () => ({ path: project, content: "[]" }))).rejects.toMatchObject(error);
});

it("项目覆盖 TCP 服务时必须提供完整端点", async () => {
	await load({ servers: { remote: { tcp: { host: "127.0.0.1", port: 2087 }, languages: { remote: "*.remote" } } } });
	const project = path.join(temp.path, "project.jsonc");
	process.env.PI_LSP_PROJECT_CONFIG = project;
	await writeFile(project, JSON.stringify({ servers: { remote: { tcp: { port: 2088 } } } }));
	await expect(loadLspConfig(temp.path)).rejects.toThrow();
	await writeFile(project, JSON.stringify({ servers: { remote: { tcp: { host: "localhost", port: 2088 } } } }));
	const loaded = await loadLspConfig(temp.path);
	expect(new LspServerRegistry(loaded).route("nested/file.remote")?.server.transport).toEqual({ type: "tcp", host: "localhost", port: 2088 });
});

it("文件选择规则写错时，状态指向需要修正的用户配置，不启动服务", async () => {
	const file = path.join(temp.path, "lsp.jsonc");
	process.env.PI_LSP_CONFIG = file;
	await writeFile(file, JSON.stringify({ servers: { demo: { ...server, languages: { demo: "../*.demo" } } } }));
	expect(await new LspManager().status(temp.path)).toMatchObject({
		enabled: false, config_path: file, last_error: expect.stringContaining("../*.demo"), servers: [],
	});
});
