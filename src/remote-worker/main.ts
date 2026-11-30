import { serve } from "./stdio.ts";
import { Console } from "node:console";
import { createInterface } from "node:readline";

// PDF 等依赖的诊断不能混入 stdout 协议帧。
globalThis.console = new Console(process.stderr);
const { openWorkspace } = await import("./server.ts");
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
await serve(lines[Symbol.asyncIterator](), openWorkspace);
