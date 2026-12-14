import { writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import * as host from "../../../../src/harness/platform/process/host-services.ts";
import { findPowerShell } from "../../../../src/harness/platform/process/shell-config.ts";
import { preserveEnv } from "../../../helpers/lifecycle.ts";
import { registeredShellTool, runBash, useShellWorkspace } from "./fixture.ts";

const temp = useShellWorkspace("opi-shell-proxy-");
const names = ["http_proxy", "https_proxy", "all_proxy", "no_proxy"].flatMap(name => [name, name.toUpperCase()]);
const http = "http://127.0.0.1:8080/";
const https = "socks5://127.0.0.1:1080";
const bypass = "localhost,127.0.0.1,::1";
const resolveProxy = vi.fn<host.HostServices["resolveProxy"]>();

preserveEnv(...names);
beforeEach(() => {
	for (const name of names) delete process.env[name];
	resolveProxy.mockReset().mockImplementation(async url => url.startsWith("http:") ? http : https);
	const services = vi.spyOn(host, "hostServices", "get").mockReturnValue({ resolveProxy, spawnAgent: vi.fn() });
	return () => services.mockRestore();
});

it("系统代理切换或关闭后，下次 Bash 调用使用新设置", async () => {
	const command = 'printf "%s" "$HTTP_PROXY|$HTTPS_PROXY|$NO_PROXY"';
	const first = await runBash(temp.path, command);
	expect(first.structuredContent).toMatchObject({ exit_code: 0, output: `${http}|${https}|${bypass}` });

	resolveProxy.mockImplementation(async url => url.startsWith("https:") ? http : undefined);
	const switched = await runBash(temp.path, command);
	expect(switched.structuredContent).toMatchObject({ exit_code: 0, output: `|${http}|${bypass}` });

	resolveProxy.mockResolvedValue(undefined);
	const direct = await runBash(temp.path, command);
	expect(direct.structuredContent).toMatchObject({ exit_code: 0, output: "||" });
});

it("保留用户的 HTTP 代理和绕过列表，只补充 HTTPS 代理", async () => {
	process.env.http_proxy = "http://user:8080";
	process.env.NO_PROXY = "example.org";
	const result = await runBash(temp.path, 'printf "%s" "$http_proxy|$HTTP_PROXY|$HTTPS_PROXY|$NO_PROXY|$no_proxy"');
	expect(result.structuredContent).toMatchObject({ exit_code: 0, output: `http://user:8080||${https}|example.org|` });
});

it("已有 ALL_PROXY 时不添加优先级更高的协议代理", async () => {
	process.env.ALL_PROXY = "socks5://user:1080";
	const result = await runBash(temp.path, 'printf "%s" "$ALL_PROXY|$HTTP_PROXY|$HTTPS_PROXY"');
	expect(result.structuredContent).toMatchObject({ exit_code: 0, output: "socks5://user:1080||" });
});

it("过滤 HTTPS_PROXY 时不通过小写变量补回代理", async () => {
	await writeFile(path.join(temp.path, "agent/configs/shell-tools.jsonc"), JSON.stringify({ environment: { remove_name_regex: ["^HTTPS_PROXY$"] } }));
	const result = await runBash(temp.path, 'printf "%s" "$HTTP_PROXY|$HTTPS_PROXY|$https_proxy"');
	expect(result.structuredContent).toMatchObject({ exit_code: 0, output: `${http}||` });
});

it("禁用环境继承时 Bash 不使用系统代理", async () => {
	await writeFile(path.join(temp.path, "agent/configs/shell-tools.jsonc"), JSON.stringify({ environment: { inherit: false } }));
	const result = await runBash(temp.path, 'printf "%s" "$HTTP_PROXY|$HTTPS_PROXY|$NO_PROXY"');
	expect(result.structuredContent).toMatchObject({ exit_code: 0, output: "||" });
});

it("系统代理解析失败时不回退到直连", async () => {
	resolveProxy.mockRejectedValueOnce(new Error("Unsupported system proxy route"));
	await expect(runBash(temp.path, "pwd")).rejects.toThrow("Unsupported system proxy route");
});

it.runIf(findPowerShell())("PowerShell 子进程收到系统代理", async () => {
	const result = await registeredShellTool("powershell").execute("proxy", { command: "[Console]::Write($env:HTTPS_PROXY)" }, undefined, undefined, {
		cwd: temp.path, sessionManager: { getSessionId: () => "proxy", getSessionFile: () => path.join(temp.path, "session.jsonl"), getBranch: () => [] },
	});
	expect(result.structuredContent).toMatchObject({ exit_code: 0, output: https });
});
