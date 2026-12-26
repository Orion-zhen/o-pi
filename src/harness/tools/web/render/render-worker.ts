import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parentPort } from "node:worker_threads";
import { EvalFlags, JSException, QuickJS } from "quickjs-wasi";
import { installationRoot, packaging } from "../../../platform/installation.ts";
import { getQuickJSWasmPath } from "../../codemode/resources.ts";
import type { RenderInput, RenderMessage } from "./render-page.ts";

if (!parentPort) throw new Error("Page renderer requires a parent port");
const port = parentPort;
const lib = readFileSync(packaging === "source"
	? new URL(import.meta.resolve("linkedom/worker"))
	: join(installationRoot(), "workers/linkedom.js"), "utf8");
const page = readFileSync(packaging === "source" ? new URL("./page.js", import.meta.url) : join(installationRoot(), "workers/page.js"), "utf8");

port.once("message", async ({ url, html, scripts, deadline, buffer }: RenderInput) => {
	const header = new Int32Array(buffer, 0, 2);
	const decoder = new TextDecoder();
	function get(request: string) {
		Atomics.store(header, 0, 0);
		port.postMessage({ request } satisfies RenderMessage);
		// 宿主在请求结束、超时或取消时统一唤醒，避免等待超时后读取上次的正文。
		Atomics.wait(header, 0, 0);
		const status = Atomics.load(header, 0);
		return { status, body: status < 0 ? "" : decoder.decode(new Uint8Array(buffer, 8, header[1])) };
	}
	function load(name: string) {
		if (name === "linkedom/worker") return lib;
		const { status, body } = get(name);
		if (status < 200 || status >= 300) throw new Error("Module request failed");
		return body;
	}

	using vm = await QuickJS.create({
		wasm: readFileSync(getQuickJSWasmPath()), memoryLimit: 64 * 1024 * 1024,
		interruptHandler: () => Date.now() >= deadline,
		moduleLoader: {
			normalize: (base, name) => name === "linkedom/worker" ? name : new URL(name, base).href,
			load,
		},
	});
	const { origin, host, hostname, protocol, pathname, search } = new URL(url);
	using location = vm.hostToHandle({ href: url, origin, host, hostname, protocol, pathname, search });
	using source = vm.newString(html);
	using request = vm.newFunction("get", target => vm.hostToHandle(get(target.toString())));
	vm.setProp(vm.global, "location", location);
	vm.setProp(vm.global, "__html", source);
	vm.setProp(vm.global, "__get", request);
	// LinkeDOM 初始化 CSS 数字序列化器时使用 Intl，QuickJS 不提供该对象。
	vm.evalCode("globalThis.Intl = { NumberFormat: class { format(n) { return String(n) } } }").dispose();
	using init = vm.evalCode(page, "page.js", EvalFlags.TYPE_MODULE);
	vm.executePendingJobs();
	const ready = await vm.resolvePromise(init);
	if ("error" in ready) throw new Error(ready.error.consume(value => value.toString()));
	ready.value.dispose();

	// 单个页面脚本的异常不阻止后续独立脚本和页面事件。
	function run(code: string, filename = url, module = false) {
		try {
			using result = vm.evalCode(code, filename, module ? EvalFlags.TYPE_MODULE : EvalFlags.TYPE_GLOBAL);
			vm.executePendingJobs();
			return result.toBoolean();
		} catch (error) {
			if (!(error instanceof JSException)) throw error;
			error.dispose();
		}
	}
	for (const script of scripts) {
		run(`document.currentScript = ${script.module ? "null" : `__scripts[${script.index}]`}`);
		if ("code" in script) run(script.code, url, script.module);
		else {
			const { status, body } = get(script.src);
			if (status >= 200 && status < 300) run(body, script.src, script.module);
		}
	}
	run('document.currentScript = null; document.readyState = "interactive"; document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }))');
	run('document.readyState = "complete"; dispatchEvent(new Event("load")); globalThis.onload?.()');
	for (let i = 0; i < 128; i++) {
		if (run("__runTimer()") === false) break;
	}
	const rendered = vm.evalCode("document.toString()").consume(value => value.toString());
	port.postMessage({ html: rendered } satisfies RenderMessage);
});
