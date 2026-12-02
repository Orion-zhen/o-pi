import { test, expect } from "../../../helpers/workspace.ts";
import { startWebProcess } from "../../../../web/web-process.ts";

test("远程菜单按宿主平台提供 WSL 连接，使用指定发行版和 Linux 路径", async ({ page, workspace: { env, cwd } }, info) => {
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
		if (process.platform !== "win32") { await expect(methods).toHaveCount(0); return; }
		const ssh = methods.getByRole("radio", { name: "SSH" });
		await expect(ssh).toBeChecked();
		await host.fill("devbox");
		await menu.getByLabel("远端路径").fill("/tmp");
		await ssh.focus();
		await page.keyboard.down("ArrowRight");
		await expect(methods.getByRole("radio", { name: "WSL" })).toBeChecked();
		await page.keyboard.up("ArrowRight");
		await expect(menu.getByLabel("远端路径")).toHaveValue("/tmp");
		const connect = menu.getByRole("button", { name: "连接", exact: true });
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
