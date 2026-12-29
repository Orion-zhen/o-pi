import { expect, it } from "vitest";
import { TooltipProvider } from "../../../../../src/gui/frontend/ui/floating/tooltip.tsx";
import { useReactFixture } from "../../../helpers/react-fixture.ts";
import { McpServerForm } from "../../../../../src/gui/frontend/features/mcp/mcp-server-form.tsx";
import { analyzeMcpDraft, importMcpServers } from "../../../../../src/gui/frontend/features/mcp/mcp-draft.ts";

const render = useReactFixture();
async function renderServer(content: string) {
	const [server] = importMcpServers(content);
	if (!server || "raw" in server) throw new Error("服务未导入");
	const { servers } = analyzeMcpDraft({ root: {}, servers: [server] });
	const issues = servers.flatMap(({ issues }) => issues);
	await render(<TooltipProvider><McpServerForm server={server} issues={issues} disabled={false} change={() => {}} /></TooltipProvider>);
	return [...document.querySelectorAll('[role="alert"]')].map((element) => element.textContent);
}

it("导入错误 MCP 配置后，字段旁显示校验信息，折叠分组标记待修复", async () => {
	const alerts = await renderServer('{"url":"https://example.com/mcp","timeout":-1,"oauth":{"clientId":23},"enabled":"yes"}');
	const expected = ["启用状态必须是布尔值。", "超时必须是大于 0 的秒数。", "必须是文本。"];
	expect(alerts).toHaveLength(expected.length);
	for (const message of expected) expect(alerts.filter((text) => text?.includes(message))).toHaveLength(1);
	const groups = [...document.querySelectorAll('[data-slot="collapsible-trigger"]')].map((element) => element.textContent);
	expect(groups).toContain("高级设置（需修复）");
	expect(groups).toContain("OAuth 高级设置（需修复）");
	expect(alerts).toContain("enabled：启用状态必须是布尔值。 请使用 JSON 修复。");
});

it.each([
	['{"url":"https://example.com/mcp","exposure":"invalid"}', "请选择有效的工具使用方式。"],
	['{"url":"https://example.com/mcp","oauth":{"clientRegistration":"invalid"}}', "请选择 auto、dcr 或 cimd。"],
])("从 JSON 导入的枚举错误只在对应字段显示一次：%s", async (content, message) => {
	const alerts = await renderServer(content);
	expect(alerts).toEqual([message]);
	const field = document.querySelector('[role="alert"]')?.closest(".mcp-field");
	expect(field?.querySelector('[role="radiogroup"]')).toBeTruthy();
});

it("工具规则保留逐行错误，合法选项与支持的别名不报错", async () => {
	await renderServer('{"command":"node","toolExposure":{"valid":"direct","alias":"codemode-deferred","invalid":"unknown","unfinished":""}}');
	expect([...document.querySelectorAll(".mcp-pair")].map((row) => row.querySelector('[role="alert"]')?.textContent))
		.toEqual([undefined, undefined, "无效值：unknown", "无效值：空"]);
});
