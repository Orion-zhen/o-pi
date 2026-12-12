import type { ClientAction } from "../../../../../src/harness/runtime/presentation/protocol/actions.ts";
import type { ClientQuery } from "../../../../../src/harness/runtime/presentation/protocol/queries.ts";
import { test, expect } from "../../../helpers/fixture.ts";
import { selectSettingsCategory } from "../../../helpers/settings-steps.ts";

test("搜索已有 SSH 主机，修改地址并添加端口后保存", async ({ gui: { page } }) => {
	const original = "Host devbox\n    HostName build.example.net # keep\n\nHost *\n    User alice\n";
	await page.route("**/api/query", (route) => {
		const { value } = route.request().postDataJSON() as { value: ClientQuery };
		return value.query === "sshConfig" ? route.fulfill({ json: original }) : route.fallback();
	});
	const saves: ClientAction[] = [];
	await page.route("**/api/action", (route) => {
		const { value } = route.request().postDataJSON() as { value: ClientAction };
		if (value.action !== "saveSshConfig") return route.fallback();
		saves.push(value);
		return route.fulfill({ status: 204 });
	});

	if (test.info().project.name === "phone") await page.getByRole("button", { name: "菜单", exact: true }).click();
	await page.getByRole("button", { name: "设置", exact: true }).click();
	await selectSettingsCategory(page, "SSH 配置");
	const settings = page.getByRole("dialog", { name: "设置", exact: true });
	await settings.getByRole("textbox", { name: "搜索主机" }).fill("build.example.net");
	await expect(settings.getByRole("button", { name: "展开 *", exact: true })).toBeHidden();
	await settings.getByRole("button", { name: "展开 devbox", exact: true }).click();
	await settings.getByRole("textbox", { name: "HostName", exact: true }).fill("new.example.net");
	await settings.getByRole("button", { name: "添加字段" }).click();
	const search = page.getByRole("textbox", { name: "搜索字段" });
	await search.fill("port");
	await search.press("ArrowDown");
	await expect(page.getByRole("button", { name: "Port", exact: true })).toBeFocused();
	await page.keyboard.press("Enter");
	const port = settings.getByRole("textbox", { name: "Port", exact: true });
	await expect(port).toBeFocused();
	await port.fill("2222");
	await settings.getByRole("button", { name: "保存", exact: true }).click();

	await expect(settings.getByRole("status", { name: "已保存" })).toBeVisible();
	expect(saves).toEqual([{ action: "saveSshConfig", original,
		content: "Host devbox\n    HostName new.example.net # keep\n    Port 2222\n\nHost *\n    User alice\n" }]);
});
