import { expect, it, vi } from "vitest";
import { BashExecution } from "../../../../../../src/gui/frontend/features/chat/messages/message.tsx";
import { Transcript } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript.tsx";
import { FileLinksContext, fileLinkResolver } from "../../../../../../src/gui/frontend/ui/content/file-links.ts";
import { assistant, source, text, user } from "../../../../../helpers/transcript-fixtures.ts";
import { rightClick, useChatFixture } from "../../../../helpers/render.ts";

const render = useChatFixture();

function desktop() {
	const copyMenu = vi.fn();
	vi.stubGlobal("opi", { copyMenu });
	return copyMenu;
}

it("Web 保留浏览器的消息和代码右键菜单", async () => {
	await render(<Transcript source={source({ messages: [{ ...user, content: "说明\n\n```js\n1\n```" }] })} />);
	expect(rightClick(".user-bubble p")).toBe(false);
	expect(rightClick(".user-bubble pre")).toBe(false);
});

it("流式追加后从第一段也能复制最新的整条消息", async () => {
	const copy = desktop();
	const update = (parts: string[]) => render(<Transcript source={source({ messages: [user], streaming: true,
		streamingMessage: assistant(parts.map(text), "pending") })} />);
	await update(["第一段"]);
	await update(["第一段", "第二段"]);
	rightClick(".assistant p");
	expect(copy).toHaveBeenCalledExactlyOnceWith("第一段\n\n第二段");
});

it("右键复制消息原文或代码，链接和选区留给原生菜单", async () => {
	const copy = desktop();
	const markdown = "**说明** [链接](https://example.org)\n\n```js\nconst n = 1;\n```";
	await render(<Transcript source={source({ messages: [user, assistant([text(markdown)], "stop")] })} />);
	rightClick(".user-bubble p");
	expect(rightClick(".assistant strong")).toBe(true);
	expect(rightClick(".assistant pre code")).toBe(true);
	expect(rightClick(".assistant a")).toBe(false);
	expect(rightClick(".assistant pre code", "const")).toBe(false);
	expect(copy.mock.calls).toEqual([[user.content], [markdown], ["const n = 1;\n"]]);
});

it("消息内的图片留给原生菜单，文件链接复制工作区路径", async () => {
	const copy = desktop();
	const message = { ...user, content: "![图片](./pic.png) [文件](./a%20b.ts)" };
	await render(<FileLinksContext value={{ resolve: fileLinkResolver("/project", "/home"), openFile: vi.fn(),
		renderImage: (path, alt) => <img src={path} alt={alt} /> }}>
		<Transcript source={source({ messages: [message] })} />
	</FileLinksContext>);
	expect(rightClick(".user-bubble img")).toBe(false);
	rightClick(".user-bubble a");
	expect(copy).toHaveBeenCalledExactlyOnceWith("a b.ts");
});

it("右键 Bash 标题复制命令，空输出不复制", async () => {
	const copy = desktop();
	await render(<BashExecution command="sleep 5" output="" />);
	expect(rightClick('.bashExecution pre[aria-label="输出"]')).toBe(false);
	rightClick(".bashExecution header");
	expect(copy).toHaveBeenCalledExactlyOnceWith("sleep 5");
});
