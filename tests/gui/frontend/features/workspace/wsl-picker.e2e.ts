import { test, expect } from "../../../helpers/workspace.ts";
import { startWebProcess } from "../../../../web/web-process.ts";

test("远程菜单提供容器命令单选组，仅 Windows 宿主提供 WSL 连接", async ({ page, workspace: { env, cwd } }, info) => {
	const distro = process.env.OPI_TEST_WSL_DISTRO;
	const backend = startWebProcess(cwd, env);
	try {
		await page.goto(await backend.ready());
		const phone = info.project.name === "phone";
		if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click();
		const picker = page.locator(phone ? ".mobile-sidebar" : ".sidebar").getByRole("combobox", { name: "工作区", exact: true });
		await picker.click();
		const menu = page.locator(".workspace-options");
		await menu.getByText("远程", { exact: true }).click();
		await menu.getByRole("button", { name: "连接远程工作区", exact: true }).click();
		const host = menu.getByLabel("主机名");
		await expect(host).toBeFocused();
		await expect(menu.getByLabel("工作区位置")).toBeHidden();
		const methods = menu.getByRole("radiogroup", { name: "连接方式" });
		const ssh = methods.getByRole("radio", { name: "SSH" });
		await expect(ssh).toBeChecked();
		await host.fill("devbox");
		await menu.getByLabel("远端路径").fill("/tmp");
		const connect = menu.getByRole("button", { name: "连接", exact: true });
		await methods.getByRole("radio", { name: "容器", exact: true }).click();
		const commands = menu.getByRole("radiogroup", { name: "容器命令" });
		await expect(commands.getByRole("radio", { name: "docker" })).toBeChecked();
		await expect(commands.getByRole("radio")).toHaveCount(2);
		await commands.getByRole("radio", { name: "podman" }).click();
		await expect(commands.getByRole("radio", { name: "podman" })).toBeChecked();
		await expect(connect).toBeDisabled();
		await menu.getByLabel("容器名称或 ID").fill("dev");
		await menu.getByLabel("远端路径").clear();
		await page.route("**/api/action", route => route.fulfill({ status: 400, body: "容器未运行" }), { times: 1 });
		const sent = page.waitForRequest("**/api/action");
		await connect.click();
		expect((await sent).postDataJSON().value).toMatchObject({ action: "workspace", path: "container://podman@dev" });
		await ssh.click();
		await expect(commands).toBeHidden();
		if (process.platform !== "win32") { await expect(methods.getByRole("radio", { name: "WSL" })).toHaveCount(0); return; }
		await menu.getByLabel("远端路径").fill("/tmp");
		await ssh.focus();
		await page.keyboard.down("ArrowRight");
		await expect(methods.getByRole("radio", { name: "WSL" })).toBeChecked();
		await page.keyboard.up("ArrowRight");
		await expect(menu.getByLabel("远端路径")).toHaveValue("/tmp");
		await expect(connect).toBeDisabled();
		await menu.getByLabel("发行版名称").fill(distro ?? "Ubuntu");
		await expect(connect).toBeEnabled();
		if (distro) {
			await connect.click();
			await expect(menu).not.toBeVisible();
			if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click();
			await expect(picker).toHaveAttribute("aria-description", `wsl://${distro}/tmp`);
		}
	} finally { await page.context().close(); await backend.close(); }
});
