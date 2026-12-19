import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { localApprovalPaths } from "../../../helpers/approval-paths.ts";
import { workspaceApprovalPaths } from "../../../../src/harness/tools/approval/request/path.ts";
import { buildBashApprovalRequest } from "../../../../src/harness/tools/approval/request/bash/parse.ts";
import { buildFileApprovalRequest } from "../../../../src/harness/tools/approval/request/tools.ts";
import type { ShellUnit } from "../../../../src/harness/tools/approval/types.ts";

const cwd = path.resolve("project");
const systemPath = path.join(path.parse(cwd).root, "etc", "hosts");
const hosts = systemPath.replaceAll("\\", "/");
const runtimeTempRoot = os.tmpdir();
const runtimeTempChild = path.join(runtimeTempRoot, "pi-approval", "work");
const opaque = { analysisFact: "shell.run-opaque-input", remember: true };

describe("approval request builder", () => {
	it("引号内的命令只是普通参数，审批目标保留参数内空格", async () => {
		const request = await bashRequest('echo   "git push  origin"');
		expect(request.units).toMatchObject([{
			target: { kind: "command", value: 'echo "git push  origin"' },
			commands: [["echo", "git push  origin"]],
			remember: true,
		}]);
	});

	it.each([
		["复合命令按 pipeline、&& 和重定向拆分", `echo ready && git push origin main | tee result.log 2>${hosts}`,
			["echo ready", "git push origin main", "tee result.log", hosts]],
		["command substitution 作为独立 unit", `echo "$(git push origin main)"`,
			[`echo "$(git push origin main)"`, "git push origin main"]],
	] as const)("%s", async (_name, command, expected) => {
		expect(await targets(command)).toEqual(expected);
	});

	it("literal shell -c 脚本递归解析，动态脚本 fail closed", async () => {
		expect(await targets(`bash -c "npm install lodash" && git push origin main`)).toEqual([
			`bash -c "npm install lodash"`,
			"npm install lodash",
			"git push origin main",
		]);

		const dynamic = await bashRequest(`read SCRIPT; bash -c "$SCRIPT"`);
		expect(dynamic.units.at(-1)).toMatchObject({
			...opaque,
			commands: [["bash", "-c", { source: '"$SCRIPT"' }]],
		});
	});

	it("语法错误退化为不可持久化的 opaque unit", async () => {
		const request = await bashRequest(`echo "unterminated`);
		expect(request.units).toEqual([expect.objectContaining(opaque)]);
	});

	it("启动状态未知且子脚本解析失败时，只为原命令追加一个 opaque unit", async () => {
		const command = `bash -c 'echo "unfinished'`;
		const request = await bashRequest(command, { BASH_ENV: "init.sh" });
		expect(request.units.map(({ analysisFact }) => analysisFact)).toEqual([undefined, "shell.run-opaque-input"]);
		expect(request.allowSessionMemory).toBe(false);
	});

	it.each([
		["审批单元超过限制", Array.from({ length: 257 }, (_value, index) => `echo ${index}`).join("; ")],
		["嵌套 Shell 超过深度限制", nestedShellCommand(9)],
	] as const)("%s时保留已分析的命令，并追加 opaque unit", async (_name, command) => {
		const request = await bashRequest(command);
		expect(request.units[0]?.target.kind).toBe("command");
		expect(request.units.length).toBeGreaterThan(1);
		expect(request.units.at(-1)).toMatchObject(opaque);
	});

	it("技能路径替换前后的写入目标均参与审批，展示仍使用原命令", async () => {
		const command = 'echo >"skill://demo/result"';
		const resolved = `${cwd.replaceAll("\\", "/")}/skills/demo/result`;
		const script = `echo >'${resolved}'`;
		const request = await buildBashApprovalRequest(command, { cwd, command: script, env: {} }, { runtime: localApprovalPaths });
		expect(request.detail.command).toBe(command);
		expect(request.units.filter((unit) => unit.action === "write_redirect").map((unit) => unit.target.value))
			.toEqual(["skill://demo/result", resolved]);
		expect(request.units.at(-1)).toMatchObject({ target: { value: command }, remember: false });
	});

	it("文件写重定向成为 path unit，fd duplication 不成为写文件 unit", async () => {
		const redirected = await bashRequest("echo hello > output.log 2>&1");
		expect(redirected.units.map((unit) => unit.target)).toEqual([
			{ kind: "command", value: "echo hello" },
			{ kind: "path", value: path.join(cwd, "output.log").replace(/\\/g, "/") },
		]);

		expect(await targets("echo hello > 1 > >(cat)")).toEqual([
			"echo hello",
			path.join(cwd, "1").replace(/\\/g, "/"),
			"cat",
		]);
	});

	it.each(["'log-$$'", "log-\\$\\$"])("没有 PID 展开的文件名仍是精确路径: %s", async (name) => {
		const request = await bashRequest(`echo ok >${name}`);
		expect(request.units[1]?.target).toEqual({ kind: "path", value: path.join(cwd, "log-$$").replaceAll("\\", "/") });
	});

	it("解析无参数 mktemp 临时文件变量", async () => {
		const request = await bashRequest(`
log=$(mktemp)
printf content > "$log"
rm -f "$log"
`);

		expect(request.units).toEqual(expect.arrayContaining([
			temporary({ action: "write_redirect", target: { kind: "path", value: "<temporary>" } }),
			temporary({ target: expect.objectContaining({ value: 'rm -f "$log"' }) }),
		]));
	});

	it.each([
		`log=$(mktemp)\nprintf content > "$log/child"`,
		`log=$(mktemp -u)\nprintf content > "$log"`,
		`log=$(mktemp --dry-run)\nprintf content > "$log"`,
	])("不把未证明由 mktemp 独占的新路径标成 temporary: %s", async (command) => {
		const request = await bashRequest(command);
		const redirect = request.units.find((unit) => unit.action === "write_redirect");
		expect(redirect).toMatchObject({ target: { kind: "command" } });
		expect(redirect?.effect_scope).toBeUndefined();
	});

	it.each([
		`log=$(mktemp cache.XXXX)\nprintf content > "$log"`,
		`log=$(mktemp --tmpdir=/tmp --suffix=.ts)\nprintf content > "$log"`,
		`log=$(mktemp --suffix .ts)\nprintf content > "$log"`,
		`log=$(mktemp -p /tmp cache.XXXX)\nprintf content > "$log"`,
		`tmpdir=$(mktemp -d ./cache.XXXX)\nrm -rf "$tmpdir"`,
	])("把静态 mktemp 变体创建的新路径标成 temporary: %s", async (command) => {
		const request = await bashRequest(command);
		const effect = request.units.find((unit) => unit.action === "write_redirect" || unit.target.value.includes("rm -rf"));
		expect(effect?.effect_scope).toBe("temporary");
	});

	it("解析 mktemp 临时目录变量并标记仅影响临时目录的单元", async () => {
		const request = await bashRequest(`
tmpdir=$(mktemp -d)
cleanup() { rm -rf "$tmpdir"; }
trap cleanup EXIT
cat > "$tmpdir/input.txt" <<'EOF'
content
EOF
for engine in xelatex lualatex; do
	(cd "$tmpdir" && "$engine" input.txt > result.txt)
done
(cd "$tmpdir" && git clean -fd && git reset --hard)
`);

		expect(request.units).toEqual(expect.arrayContaining([
			temporary({ action: "execute", target: expect.objectContaining({ value: `rm -rf "$tmpdir"` }) }),
			temporary({ action: "write_redirect", target: { kind: "path", value: "<temporary>/input.txt" } }),
			temporary({ action: "write_redirect", target: { kind: "path", value: "<temporary>/result.txt" } }),
			temporary({ action: "execute", commands: [["git", "clean", "-fd"]] }),
			temporary({ action: "execute", commands: [["git", "reset", "--hard"]] }),
		]));
		expect(request.units.flatMap((unit) => unit.commands ?? [])).toEqual(expect.arrayContaining([
			["xelatex", "input.txt"],
			["lualatex", "input.txt"],
		]));
	});

	it("把系统临时目录后代中的 Bash 文件操作标记为 temporary", async () => {
		const request = await bashRequest(`
rm -rf "${runtimeTempChild}"
cat > "${path.join(runtimeTempChild, "output.txt")}"
(cd "${runtimeTempChild}" && git clean -fd)
`);
		expect(request.units).toEqual(expect.arrayContaining([
			temporary({ commands: [["rm", "-rf", runtimeTempChild]] }),
			temporary({ target: { kind: "path", value: path.join(runtimeTempChild, "output.txt").replace(/\\/g, "/") } }),
			temporary({ commands: [["git", "clean", "-fd"]] }),
		]));
	});

	it("不把与临时根同前缀的相邻目录标成 temporary", async () => {
		const sibling = path.join(`${runtimeTempRoot}-other`, "work");
		const request = await bashRequest(`rm -rf "${sibling}"`);
		expect(request.units[0]).toBeDefined();
		expect(request.units[0]?.effect_scope).toBeUndefined();
	});

	it.each([
		`rm -rf "${runtimeTempRoot}"`,
		`rm -rf "${path.join(runtimeTempRoot, "..", "outside")}"`,
	])("不把系统临时目录根或逃逸路径标成 temporary: %s", async (command) => {
		const request = await bashRequest(command);
		expect(request.units[0]).toBeDefined();
		expect(request.units[0]?.effect_scope).toBeUndefined();
	});

	it.each([
		`tmpdir=/etc\nrm -rf "$tmpdir"`,
		`tmpdir='<temporary>'\nrm -rf "$tmpdir"`,
		`tmpdir=$(mktemp -d)\ntmpdir=/etc\nrm -rf "$tmpdir"`,
		`tmpdir=$(mktemp -d)\nread tmpdir\nrm -rf "$tmpdir"`,
		`tmpdir=$(mktemp -d)\nfor tmpdir in /etc; do rm -rf "$tmpdir"; done`,
		`tmpdir=$(mktemp -d)\nrm -rf "$tmpdir" /etc/hosts`,
		`tmpdir=$(mktemp -d)\nsudo rm -rf "$tmpdir"`,
		`tmpdir=$(mktemp -d)\nrm -rf "$tmpdir/../outside"`,
		`tmpdir=$(mktemp -d)\n(cd "$tmpdir"; rm -rf .)`,
		`tmpdir=$(mktemp -d)\n(cd "$tmpdir" && git -C /etc clean -fd)`,
	])("不把未证明仅影响临时目录的命令标成 temporary: %s", async (command) => {
		const request = await bashRequest(command);
		const destructive = request.units.find(({ target }) => target.value.includes("rm -rf") || target.value.includes("git -C /etc clean -fd"));
		expect(destructive).toBeDefined();
		expect(destructive?.effect_scope).toBeUndefined();
	});

	it("env wrapper 保留命令原文与解包后的有效命令", async () => {
		const request = await bashRequest("env -u NODE_ENV npm install lodash");
		expect(request.units[0]).toMatchObject({
			target: { value: "env -u NODE_ENV npm install lodash" },
			commands: [["env", "-u", "NODE_ENV", "npm", "install", "lodash"], ["npm", "install", "lodash"]],
		});
	});

	it.each([
		["write", write(path.join(runtimeTempRoot, "pi-approval", "file"))],
		["edit", edit(path.join(runtimeTempRoot, "pi-approval", "file"))],
	] as const)("%s 工具把系统临时目录后代标成 temporary", async (_tool, event) => {
		const request = buildFileApprovalRequest(event, cwd, localApprovalPaths);
		expect(request.unit.effect_scope).toBe("temporary");
	});

	it.each([write("~/.config/approval-test"), edit("~/.config/approval-test")])("文件工具审批与实际路径解析使用相同的 home 展开", async (event) => {
		const request = buildFileApprovalRequest(event, cwd, localApprovalPaths);
		expect(request.unit.target).toEqual({
			kind: "path",
			value: path.join(os.homedir(), ".config", "approval-test").replaceAll("\\", "/"),
		});
	});

	it.runIf(process.platform === "linux")("过滤掉 TMPDIR 后远端文件与 Bash 审批仍使用同一远端临时根", async () => {
		const file = path.join(runtimeTempChild, "out");
		const remote = workspaceApprovalPaths({ paths: path.posix, homeDirectory: "/remote/home", temporaryDirectory: "/remote/temp" });
		expect(buildFileApprovalRequest(write(file), cwd, remote).unit.effect_scope).toBeUndefined();
		expect(buildFileApprovalRequest(edit("/remote/temp/job/out"), cwd, remote).unit.effect_scope).toBe("temporary");
		const command = 'echo value > out; rm out';
		const request = await buildBashApprovalRequest(command, { command, cwd: runtimeTempChild, env: {} }, { runtime: remote });
		expect(request.units.map(unit => unit.target.value)).toContain(file);
		expect(request.units.some(unit => unit.effect_scope === "temporary")).toBe(false);
		const inRemoteTemp = await buildBashApprovalRequest(command, { command, cwd: "/remote/temp/job", env: {} }, { runtime: remote });
		expect(inRemoteTemp.units.find(unit => unit.action === "write_redirect")?.effect_scope).toBe("temporary");
	});

	it.each(["relative-temp", "/"])("远端临时根 %s 不产生路径豁免", async (temporaryDirectory) => {
		const remote = workspaceApprovalPaths({ paths: path.posix, homeDirectory: "/home/dev", temporaryDirectory });
		const command = "echo ok > out";
		const cwd = "/app/relative-temp";
		expect(buildFileApprovalRequest(write("out"), cwd, remote).unit.effect_scope).toBeUndefined();
		const request = await buildBashApprovalRequest(command, { command, cwd, env: { TMPDIR: "/app" } }, { runtime: remote });
		const redirect = request.units.find(unit => unit.action === "write_redirect");
		expect(redirect).toBeDefined();
		expect(redirect?.effect_scope).toBeUndefined();
	});

	it("Bash 引号内的波浪号仍是字面路径", async () => {
		const request = await bashRequest('echo value > "~/approval-test"');
		expect(request.units[1]?.target).toEqual({
			kind: "path",
			value: path.join(cwd, "~", "approval-test").replaceAll("\\", "/"),
		});
	});

	it.each([
		["write /etc/hosts 生成路径审批单元", write(systemPath), "write", "write_file", hosts],
		["edit 普通项目文件生成路径审批单元", edit("src/index.ts"), "edit", "edit_file", path.join(cwd, "src", "index.ts").replaceAll("\\", "/")],
	] as const)("%s", (_name, event, tool, action, value) => {
		const request = buildFileApprovalRequest(event, cwd, localApprovalPaths);
		expect(request).toMatchObject({ tool });
		expect(request.unit).toMatchObject({ action, remember: true });
		expect(request.unit.target).toEqual({ kind: "path", value });
	});

	it.each([
		[write("skill://demo/"), "skill://demo"],
		[write("skill://demo/SKILL.md"), "skill://demo/SKILL.md"],
		[edit("skill://demo/references/testing.md"), "skill://demo/references/testing.md"],
	] as const)("审批规则匹配规范的技能逻辑路径", async (event, expected) => {
		const request = buildFileApprovalRequest(event, cwd, localApprovalPaths);
		expect(request.unit.target).toMatchObject({ kind: "path", value: expected });
	});
});

function temporary(unit: Partial<ShellUnit>) {
	return expect.objectContaining({ ...unit, effect_scope: "temporary" });
}

async function targets(command: string) {
	const request = await bashRequest(command);
	return request.units.map(unit => unit.target.value);
}

function bashRequest(command: string, env: NodeJS.ProcessEnv = {}) {
	return buildBashApprovalRequest(command, { command, cwd, env }, { runtime: localApprovalPaths });
}

function nestedShellCommand(depth: number): string {
	let command = "echo ok";
	for (let level = 0; level < depth; level += 1) command = `bash -c ${JSON.stringify(command)}`;
	return command;
}

function write(filePath: string) {
	return { toolName: "write" as const, input: { path: filePath, content: "x" } };
}

function edit(filePath: string) {
	return { toolName: "edit" as const, input: { path: filePath, edits: [{ old: "a", new: "b" }] } };
}
