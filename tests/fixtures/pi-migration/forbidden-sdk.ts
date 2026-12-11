import { expect } from "vitest";

// 同时拦截包入口和私有路径。即使业务边界捕获加载错误，用例也不能通过。
const message = "本地会话不应加载 pi-coding-agent";
expect.soft(false, message).toBe(true);
throw new Error(message);
