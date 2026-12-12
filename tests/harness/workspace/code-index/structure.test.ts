import { expect, it } from "vitest";
import { analyzeCodeFile } from "../../../../src/harness/workspace/code-index/parser.ts";

it.each([
	["client.py", "def run(client):\n    submit = lambda: client.send()\n    return submit()", "run.submit", ["send"]],
	["client.go", "package api\nfunc run(client *Client) { submit := func() { client.Send() }; submit() }", "run.submit", ["Send"]],
	["client.rs", "fn run(client: &Client) { let submit = || client.send(); submit(); }", "run.submit", ["send"]],
	["client.cpp", "void run(Client *client) { auto submit = [client]() { client->send(); }; submit(); }", "run.submit", ["send"]],
	["publish.sh", "publish() { git push origin \"$1\"; }", "publish", ["git"]],
	["module.psm1", "# 🧪\r\nfunction Invoke-Probe($cmd) { Get-Item . | Out-String; & $cmd }", "Invoke-Probe", ["Get-Item", "Out-String"]],
] as const)("%s 为指定函数的定义导航提供静态调用目标", async (path, text, owner, names) => {
	const index = await analyzeCodeFile(path, text);
	const unit = index.units.find(unit => unit.qualifiedName === owner);
	expect(unit).toBeDefined();
	const calls = index.callSites?.filter(call => call.ownerId === unit?.id);
	expect(calls?.map(call => call.lookupByte)).toEqual(names.map(name => Buffer.byteLength(text.slice(0, text.indexOf(name)))));
});
