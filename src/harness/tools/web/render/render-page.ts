import { parseHTML } from "linkedom";
import { createTypeScriptWorker } from "../../../platform/workers/typescript-worker.ts";
import type { HtmlPage } from "../content/types.ts";
import { fetchHttpUrl, type HttpClientOptions } from "../network/http-client.ts";
import { validateRequestUrl } from "../network/network-policy.ts";
import { waitWithSignal } from "../network/response-body.ts";
import type { HttpResponseSummary } from "../network/types.ts";

const SCRIPT_TYPES = new Set(["module", "text/javascript", "application/javascript"]);
type PageScript = { index: number; module: boolean } & ({ src: string } | { code: string });

export interface RenderInput {
	url: string;
	html: string;
	scripts: PageScript[];
	deadline: number;
	memoryLimit: number;
	buffer: SharedArrayBuffer;
}

export type RenderMessage = { request: string } | { html: string };

function scriptTarget(url: string, base: URL, options: HttpClientOptions) {
	const target = validateRequestUrl(url, options.context.privateNetworkGrant?.origin, base);
	if ("status" in target || target.url.origin !== base.origin) return;
	return target;
}

export async function parsePage(html: string, response: HttpResponseSummary, options: HttpClientOptions): Promise<HtmlPage> {
	const { document } = parseHTML(html);
	const base = new URL(response.finalUrl);
	const scripts: PageScript[] = [];
	let blocked = false;
	for (const [index, node] of document.querySelectorAll("script").entries()) {
		const type = node.getAttribute("type")?.trim().toLowerCase();
		if (type && !SCRIPT_TYPES.has(type)) continue;
		if (node.hasAttribute("nomodule") || node.closest("noscript")) continue;
		const module = type === "module";
		const src = node.getAttribute("src");
		if (src === null) {
			const code = node.textContent;
			if (code.trim()) scripts.push({ index, module, code });
			continue;
		}
		if (!src.trim()) continue;
		const target = scriptTarget(src, base, options);
		if (target) scripts.push({ index, module, src: target.url.href });
		else blocked = true;
	}
	if (!scripts.length) return { document, scripts: blocked ? "blocked" : "none" };
	const rendered = await renderPage(html, scripts, base, response, options);
	return { document: parseHTML(rendered).document, scripts: "rendered" };
}

async function renderPage(html: string, scripts: PageScript[], base: URL, response: HttpResponseSummary, options: HttpClientOptions) {
	const { webfetch } = options.config;
	const duration = webfetch.timeout_seconds * 1000;
	const deadline = Date.now() + duration;
	const timeout = AbortSignal.timeout(duration);
	const signal = options.context.signal ? AbortSignal.any([options.context.signal, timeout]) : timeout;
	const memoryLimit = webfetch.limits.render_memory_mib * 1024 * 1024;
	const maxBytes = Math.min(4 * 1024 * 1024, webfetch.limits.response_bytes);
	const budget = { remaining: maxBytes };
	let requests = 0;
	// QuickJS 的模块加载器是同步的。只有渲染线程等待，宿主仍异步执行 HTTP 请求。
	const buffer = new SharedArrayBuffer(8 + maxBytes);
	const header = new Int32Array(buffer, 0, 2);
	const bytes = new Uint8Array(buffer, 8);
	async function load(url: string) {
		if (requests >= 8 || budget.remaining <= 0) return -1;
		const target = scriptTarget(url, base, options);
		if (!target) return -1;
		requests++;
		const result = await fetchHttpUrl(target, options, { kind: "script", signal, budget });
		if ("status" in result) {
			if (result.authenticated) response.authenticated = true;
			return -1;
		}
		response.authenticated ||= result.response.authenticated;
		bytes.set(result.body);
		header[1] = result.body.length;
		return result.response.httpStatus;
	}

	function reply(status: number) {
		Atomics.store(header, 0, status);
		Atomics.notify(header, 0);
	}

	const worker = createTypeScriptWorker(new URL("./render-worker.ts", import.meta.url));
	try {
		const rendered = await waitWithSignal(signal, () => new Promise<string>((resolve, reject) => {
			worker.on("message", (message: RenderMessage) => {
				if (Date.now() >= deadline) reject(new DOMException("Page rendering timed out.", "TimeoutError"));
				else if ("html" in message) resolve(message.html);
				else void load(message.request).then(reply, reject);
			});
			worker.once("error", reject);
			worker.once("exit", code => reject(new Error(`Page renderer exited with code ${code}.`)));
			worker.postMessage({ url: base.href, html, scripts, deadline, memoryLimit, buffer } satisfies RenderInput);
		}));
		response.downloadedBytes += maxBytes - budget.remaining;
		return rendered;
	} finally {
		reply(-1);
		void worker.terminate();
	}
}
