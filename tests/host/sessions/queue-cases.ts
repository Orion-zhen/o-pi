import { host, events, askBeforeWrite, snapshot, send, dispatch } from "../app-fixture.ts";
import { readDialogs } from "../read-snapshot.ts";
import { createCanvas } from "@napi-rs/canvas";
import { prompt } from "../../helpers/session-fixture.ts";
import { beforeEach, describe, expect, it } from "vitest";
import { recordEvents } from "../fixtures.ts";

describe("消息队列同步", () => {
	beforeEach(askBeforeWrite);
	it("暂停时按引导、跟进顺序退回纯图片消息，快照不携带图片数据", async () => {
		const start = events.length;
		const images = [1, 2].map(size => ({ data: createCanvas(size, size).toBuffer("image/png").toString("base64"), mimeType: "image/png" as const }));
		const task = send("读取文件并写入结果");
		try {
			await expect.poll(() => readDialogs(host).length).toBe(1);
			await dispatch({ ...prompt(""), images: images.slice(1) });
			await dispatch({ ...prompt(""), images: images.slice(0, 1), behavior: "steer" });
			const { queue, sessionId } = snapshot();
			for (const image of images) expect(JSON.stringify(queue)).not.toContain(image.data);
			await dispatch({ action: "pause" });
			await task;
			const edits = events.slice(start).filter(event => event.type === "editor");
			expect(edits).toEqual([{ type: "editor", sessionId, mode: "prepend", text: "", images }]);
		} finally {
			await dispatch({ action: "abort" });
			await task;
		}
	});

	it.each([false, true])("普通停止按投递顺序取回队列且仅回填发起客户端，queued=%s", async (queued) => {
		const id = snapshot().sessionId;
		const start = events.length;
		const other = host.host.createClient(id);
		const otherEvents = recordEvents(other);
		const task = send("读取文件并写入结果");
		try {
			await expect.poll(() => readDialogs(host).length).toBe(1);
			if (queued) {
				await send("下一条跟进");
				for (const text of ["第一条引导", "第二条引导"]) await dispatch({ ...prompt(text), behavior: "steer" });
			}
			await dispatch({ action: "abort" });
			await task;
			expect(snapshot()).toMatchObject({ running: false, compacting: false,
				queue: { steering: [], followUp: [] } });
			expect(snapshot().messages.filter((message) => message.role === "user")).toHaveLength(1);
			const text = "第一条引导\n\n第二条引导\n\n下一条跟进";
			const restored = events.slice(start).filter(event => event.type === "editor");
			expect(restored).toEqual(queued ? [{ type: "editor", sessionId: id, text, mode: "prepend" }] : []);
			expect(otherEvents.filter((event) => event.type === "editor")).toEqual([]);
		} finally {
			other.close();
			await dispatch({ action: "abort" });
			await task;
		}
	});
});
