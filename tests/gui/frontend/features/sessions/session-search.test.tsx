import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { useSessionSearch } from "../../../../../src/gui/frontend/features/sessions/use-session-search.ts";
import { SearchExcerptText } from "../../../../../src/gui/frontend/features/sessions/search-excerpt.tsx";
import type { GlobalSend } from "../../../../../src/gui/frontend/connection/connection.ts";
import type { GlobalQuery, Query } from "../../../../../src/protocol/queries.ts";
import type { SessionSearchPage } from "../../../../../src/protocol/session-search.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";

const render = useReactFixture(() => { vi.useRealTimers(); vi.resetAllMocks(); });
const query = vi.fn<Query<GlobalQuery>>();
const send = vi.fn<GlobalSend>();
const report = vi.fn();
beforeEach(() => { vi.useFakeTimers(); send.mockResolvedValue(undefined); });

let search: ReturnType<typeof useSessionSearch>;
function View({ cwd = "/project", connected = true, revision = 0 }: { cwd?: string; connected?: boolean; revision?: number }) {
	search = useSessionSearch(cwd, connected, query as Query<GlobalQuery>, send, report, revision);
	return null;
}
const empty: SessionSearchPage = { hits: [], done: true, total: 0, scanned: 0 };
const firstPage: SessionSearchPage = {
	done: false, total: 2, scanned: 1,
	hits: [{ path: "one", source: "user", excerpt: { text: "中文片段", ranges: [[0, 2]] } }],
};
const type = (text: string) => act(() => search.setText(text));
const tick = () => act(() => vi.advanceTimersByTimeAsync(250));
async function startSearch() {
	await render(<View />);
	await type("中文");
	await tick();
}
function searchRequest(index: number) {
	const request = query.mock.calls[index]?.[0];
	if (request?.query !== "searchSessions") throw new Error("未发起搜索");
	return request;
}

it("正文摘要保留来源、词间空白和 Unicode 高亮，前文可独立裁剪", async () => {
	const prefix = "…前文说明 ";
	const first = "大小";
	const between = "之间还有一些说明";
	const second = "𠮷😀中文";
	const text = prefix + first + between + second + "后文";
	const next = prefix.length + first.length + between.length;
	await render(<SearchExcerptText label="助手: " value={{ text, ranges: [[prefix.length, prefix.length + first.length], [next, next + second.length]] }} />);
	expect(document.querySelector(".search-excerpt-prefix")?.textContent).toBe("助手: …前文说明\u00a0");
	expect(document.querySelector(".search-excerpt-match")?.textContent).toBe(first + between + second + "后文");
	expect([...document.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual([first, second]);
});

it("未选择工作区时保留输入，不显示搜索中或发起查询", async () => {
	await render(<View cwd="" />);
	await type("中文");
	expect(search.text).toBe("中文");
	expect(search.result).toBeUndefined();
	await tick();
	expect(query).not.toHaveBeenCalled();
});

it("连续输入只搜最后一项，首批结果可读，清空取消在途分页", async () => {
	const next = Promise.withResolvers<SessionSearchPage>();
	query.mockResolvedValueOnce(firstPage).mockReturnValueOnce(next.promise);
	await render(<View />);
	await type("中");
	await type("中文");
	expect(query).not.toHaveBeenCalled();
	await tick();
	const request = searchRequest(0);
	expect(request).toMatchObject({ text: "中文", cwd: "/project" });
	const { id } = request;
	expect(query).toHaveBeenLastCalledWith({ query: "continueSessionSearch", id });
	expect(search.result).toMatchObject({ state: "searching", scanned: 1, total: 2, hits: firstPage.hits });
	await type("");
	expect(search.result).toBeUndefined();
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "cancelSessionSearch", id });
	await act(async () => next.resolve({ ...empty, scanned: 2, total: 2 }));
	expect(search.result).toBeUndefined();
});

it("首批返回前切换搜索，取消失败仍能继续，迟到结果不能覆盖新查询", async () => {
	const first = Promise.withResolvers<SessionSearchPage>();
	query.mockReturnValueOnce(first.promise).mockResolvedValueOnce(empty);
	send.mockRejectedValueOnce(new Error("取消失败"));
	await startSearch();
	const { id } = searchRequest(0);
	await type("另一个");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "cancelSessionSearch", id });
	expect(report).toHaveBeenCalledWith("取消失败");
	await tick();
	const next = searchRequest(1);
	expect(next.text).toBe("另一个");
	expect(next.id).not.toBe(id);
	await act(async () => first.resolve(firstPage));
	expect(query).toHaveBeenCalledTimes(2);
	expect(search.text).toBe("另一个");
	expect(search.result).toMatchObject({ state: "done", hits: [] });
});

it("正文失效通知重新搜索并清除旧结果，不依赖列表更新", async () => {
	query.mockResolvedValueOnce({ ...firstPage, done: true, total: 1 }).mockResolvedValueOnce(empty);
	await startSearch();
	expect(search.result?.hits).toEqual(firstPage.hits);
	await render(<View revision={1} />);
	expect(search.result?.hits).toEqual([]);
	await tick();
	expect(query).toHaveBeenCalledTimes(2);
	expect(search.result?.state).toBe("done");
});

it("工作区切换清空输入，不恢复上一个工作区的旧搜索", async () => {
	query.mockResolvedValue(empty);
	await startSearch();
	await render(<View cwd="/other" />);
	expect(search.result).toBeUndefined();
	await render(<View />);
	expect(search.text).toBe("");
});

it("查询失败和断连显示错误，不被当作空结果，恢复后重新查询", async () => {
	query.mockRejectedValueOnce(new Error("读取失败")).mockResolvedValueOnce(empty);
	await startSearch();
	expect(search.result).toMatchObject({ state: "error", message: "读取失败" });
	await render(<View connected={false} />);
	expect(search.result).toMatchObject({ state: "error", message: expect.stringContaining("连接已断开") });
	await render(<View />); await tick();
	expect(search.result?.state).toBe("done");
});
