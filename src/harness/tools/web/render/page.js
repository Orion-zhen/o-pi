// 只在 QuickJS 内加载。网络桥只提供文本读取，Cookie 由宿主管理。
import { parseHTML, Event, EventTarget, CustomEvent, Element } from "linkedom/worker";

const { document, addEventListener, removeEventListener, dispatchEvent, navigator } = parseHTML(globalThis.__html);
delete globalThis.__html;
Object.defineProperty(Element.prototype, "innerText", { set(value) { this.textContent = value; } });
const timers = new Map();
let id = 0;
let now = 0;
function setTimeout(callback, delay, ...args) {
	timers.set(++id, { time: now + Math.max(0, Number(delay) || 0), run: () => callback(...args) });
	return id;
}
function runTimer() {
	if (!timers.size) return false;
	const [key, timer] = [...timers].sort((a, b) => a[1].time - b[1].time)[0];
	timers.delete(key);
	now = timer.time;
	timer.run();
	return true;
}

async function fetch(url, options = {}) {
	if (options.method && options.method.toUpperCase() !== "GET") throw new TypeError("Only GET is supported");
	const { status, body } = __get(String(url));
	if (status < 0) throw new TypeError("Page request failed");
	return { status, ok: status >= 200 && status < 300, text: async () => body, json: async () => JSON.parse(body) };
}

class XMLHttpRequest extends EventTarget {
	readyState = 0;
	status = 0;
	open(method, url) {
		this.method = method;
		this.url = url;
		this.readyState = 1;
	}
	async send() {
		let event;
		try {
			const result = await fetch(this.url, { method: this.method });
			this.status = result.status;
			this.responseText = await result.text();
			this.response = this.responseType === "json" ? JSON.parse(this.responseText) : this.responseText;
			event = "load";
		} catch {
			event = "error";
		}
		this.readyState = 4;
		for (const name of ["readystatechange", event, "loadend"]) {
			const e = new Event(name);
			this.dispatchEvent(e);
			this[`on${name}`]?.(e);
		}
	}
}

Object.assign(globalThis, {
	window: globalThis, self: globalThis, document, Event, EventTarget, CustomEvent, fetch, XMLHttpRequest,
	addEventListener, removeEventListener, dispatchEvent, navigator, performance: { now: () => now },
	setTimeout, clearTimeout: key => timers.delete(key),
	// QuickJS 原生微任务抛错会打断队列，使后续微任务晚于下一个定时器执行。
	queueMicrotask: fn => Promise.resolve().then(fn),
	requestAnimationFrame: fn => setTimeout(() => fn(now), 16), cancelAnimationFrame: key => timers.delete(key),
	__runTimer: runTimer, __scripts: Array.from(document.querySelectorAll("script")),
});
document.readyState = "loading";
