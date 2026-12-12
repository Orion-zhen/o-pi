#!/usr/bin/env bun
import path from "node:path";
import { readFile } from "node:fs/promises";
import { initializeApplication } from "../harness/runtime/initialize.ts";
import { parseWebArgs } from "./args.ts";
import { childRole, runChildProcess } from "../harness/runtime/child/entry.ts";
import { installationRoot, packaging } from "../harness/platform/installation.ts";

process.title = "opi-web";

const role = childRole();
if (role) await runChildProcess(role);
else {
	const values = parseWebArgs(process.argv.slice(2));
	await initializeApplication(values.agentDir);
	const [{ AppHost }, { startWebServer }, { exportHtml }] = await Promise.all([
		import("../harness/runtime/host/host.ts"), import("../gui/host/web-server.ts"), import("../gui/host/session/html.ts"),
	]);
	const gui = new AppHost(exportHtml);
	const tls =
		values.cert && values.key ? { cert: await readFile(values.cert), key: await readFile(values.key) } : undefined;
	const server = await startWebServer(gui, {
		host: values.host,
		port: values.port,
		assets: path.join(installationRoot(), packaging === "source" ? "dist/gui" : "gui"),
		...(tls ? { tls } : {}),
	});
	console.log(`opi-web: ${server.url}/`);
	let closing = false;
	const close = async () => {
		if (closing) return;
		closing = true;
		await server.close();
		await gui.dispose();
	};
	process.once("SIGINT", () => {
		void close();
	});
	process.once("SIGTERM", () => {
		void close();
	});
	void gui
		.start(values.cwd)
		.catch((error: unknown) => gui.reportStartupError(error));
}
