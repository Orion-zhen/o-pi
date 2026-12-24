import { chromium } from "@playwright/test";
import { replayTranscript, scrollSnapshot } from "./helpers/transcript-live-fixture.ts";
import { sessionSnapshot } from "../helpers/snapshot-fixture.ts";
import { welcomeIdle } from "../../src/gui/frontend/app/welcome/welcome-timing.ts";
import { windDuration } from "../../src/gui/frontend/app/welcome/welcome-wind.ts";

const rate = Number(process.env.CPU_RATE ?? 1);
const browser = await chromium.launch({ headless: true, args: process.argv.slice(2) });
try {
	const { gpu } = await (await browser.newBrowserCDPSession()).send("SystemInfo.getInfo");
	console.log(browser.version(), gpu.auxAttributes?.glRenderer, gpu.featureStatus?.gpu_compositing, `CPU ×${rate}`);
	const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
	const client = await page.context().newCDPSession(page);
	await client.send("Performance.enable");
	const metrics = async () => new Map((await client.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
	async function measure(scene: string, action: () => Promise<void>) {
		const before = await metrics();
		const sampler = await page.evaluateHandle(() => new Promise<() => number[]>((resolve) => {
			const frames: number[] = [];
			let id: number;
			function tick() {
				frames.push(performance.now());
				id = requestAnimationFrame(tick);
			}
			requestAnimationFrame(() => {
				tick();
				resolve(() => { cancelAnimationFrame(id); return frames; });
			});
		}));
		await action();
		const frames = await sampler.evaluate(stop => stop());
		await sampler.dispose();
		const after = await metrics();
		const times = frames.slice(1).map((time, index) => time - Number(frames[index])).sort((a, b) => a - b);
		const delta = (name: string) => Math.round((Number(after.get(name)) - Number(before.get(name))) * 1000);
		console.log(JSON.stringify({ scene, ms: delta("Timestamp"), intervals: times.length,
			p95: Math.round(Number(times[Math.ceil(times.length * 0.95) - 1])), max: Math.round(Number(times.at(-1))),
			over25: times.filter(t => t > 25).length, main: delta("TaskDuration"), js: delta("ScriptDuration"),
			style: delta("RecalcStyleDuration"), layout: delta("LayoutDuration"), heapMB: Math.round(Number(after.get("JSHeapUsedSize")) / 1048576) }));
	}
	const snapshot = scrollSnapshot(100);
	const channel = await replayTranscript(page, snapshot);
	try {
		const reader = page.locator(".transcript");
		await reader.getByText("新内容", { exact: true }).waitFor();
		await page.waitForTimeout(1200);
		await client.send("Emulation.setCPUThrottlingRate", { rate });
		await measure("等待", () => page.waitForTimeout(1200));
		for (const panel of ["侧栏", "会话信息"]) {
			await measure(panel, async () => {
				for (const action of ["收起", "展开"]) {
					await page.locator(`[aria-label="${action}${panel}"]`).evaluate((button: HTMLButtonElement) => button.click());
					await page.waitForTimeout(panel === "侧栏" ? 500 : 1400);
				}
			});
		}
		await measure("滚动", async () => {
			for (const delta of [-3800, 3800]) {
				await reader.evaluate((element, top) => { element.scrollBy({ top, behavior: "smooth" }); }, delta);
				await page.waitForTimeout(1100);
			}
		});
		await measure("流式", async () => {
			let text = "新内容\n\n" + "包含 **强调**、`代码` 与中文的段落。\n\n".repeat(60);
			for (let index = 0; index < 40; index++) {
				text += `新增片段${index}。`;
				channel.accept({ type: "stream", sessionId: snapshot.sessionId, appendOnly: true,
					value: { ...snapshot.streamingMessage, content: [{ type: "text", text }] } });
				await page.waitForTimeout(32);
			}
			await reader.getByText("新增片段39。", { exact: false }).last().waitFor();
			await page.waitForTimeout(300);
		});
		await measure("设置", async () => {
			await page.getByRole("button", { name: "设置", exact: true }).click();
			await page.getByRole("button", { name: "分区调整", exact: true }).waitFor();
			await page.waitForTimeout(450);
			await page.getByRole("button", { name: "关闭面板", exact: true }).click();
			await page.waitForTimeout(450);
		});
		const welcome = { ...sessionSnapshot(), sessionId: "welcome" };
		channel.accept({ type: "selected", session: { id: welcome.sessionId, cwd: welcome.cwd, path: "welcome.jsonl" } });
		channel.accept({ type: "snapshot", value: welcome });
		const hair = page.locator(".welcome-illustration > g path").first();
		await hair.waitFor();
		const resting = await hair.getAttribute("d");
		for (const [scene, choice, seconds] of [["欢迎页吹风", 0.25, windDuration], ["欢迎页捧起", 0.75, welcomeIdle.offer.duration]] as const) {
			// 固定本次待机动作，用真实输入重置等待时间，保留浏览器动画时钟。
			await page.evaluate(value => { Math.random = () => value; }, choice);
			await page.keyboard.press("Shift");
			await page.waitForTimeout(welcomeIdle.delayMs);
			await measure(scene, async () => {
				await page.waitForTimeout(seconds * 500);
				if (await hair.getAttribute("d") === resting) throw new Error(`${scene}未播放`);
				await page.waitForTimeout(seconds * 500);
			});
		}
	} finally { channel.close(); }
} finally { await browser.close(); }
