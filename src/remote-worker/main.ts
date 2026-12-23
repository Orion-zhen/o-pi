import { Console } from "node:console";

// PDF 等依赖的诊断不能混入 stdout 协议帧。
globalThis.console = new Console(process.stderr);
const { serve } = await import("./stdio.ts");
await serve();
