import { chmod, stat } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { checkOPetEndpointDirectory, resolveOPetEndpoint } from "../../../../src/harness/integrations/o-pet/endpoint.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-o-pet-");
preserveEnv("O_PET_ENDPOINT", "XDG_RUNTIME_DIR", "USERNAME", "USERPROFILE");

it.skipIf(process.platform !== "win32")("Windows 与桌宠使用相同的环境变量和管道名", () => {
	delete process.env.O_PET_ENDPOINT;
	process.env.USERNAME = "pet-reader";
	process.env.USERPROFILE = "C:\\Users\\Pet Reader";
	expect(resolveOPetEndpoint()).toBe("\\\\.\\pipe\\o-pet-c95bac3eebce0a6f");
});

it.skipIf(process.platform !== "linux")("Linux 默认使用 XDG runtime 端点", () => {
	delete process.env.O_PET_ENDPOINT;
	process.env.XDG_RUNTIME_DIR = temp.path;
	expect(resolveOPetEndpoint()).toBe(path.join(temp.path, "o-pet.sock"));
});

it.skipIf(process.platform === "win32")("客户端不创建缺失的端点目录", async () => {
	const directory = path.join(temp.path, "missing");
	await expect(checkOPetEndpointDirectory(path.join(directory, "pet.sock"))).rejects.toMatchObject({ code: "ENOENT" });
	await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
});

it.skipIf(process.platform === "win32")("端点目录开放给其他用户时拒绝连接", async () => {
	await chmod(temp.path, 0o755);
	await expect(checkOPetEndpointDirectory(path.join(temp.path, "pet.sock"))).rejects.toThrow(/only be accessible by the current user/);
});
