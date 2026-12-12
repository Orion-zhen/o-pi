import { performance } from "node:perf_hooks";
import { loadTypeScript, writeJson } from "../benchmark/loader.mjs";

const started = performance.now();
const module = await loadTypeScript("src/harness/context/token-counter.ts");
const imported = performance.now();
const firstO200k = await module.countTextTokens("benchmark English 中文 mixed input", { provider: "openai", modelId: "gpt-5" });
const firstO200kCompleted = performance.now();
const warmO200k = await module.countTextTokens("second benchmark input", { provider: "openai", modelId: "gpt-5" });
const warmO200kCompleted = performance.now();
const firstCl100k = await module.countTextTokens("benchmark legacy GPT tokenizer", { provider: "openai", modelId: "gpt-4" });
const firstCl100kCompleted = performance.now();
const warmCl100k = await module.countTextTokens("second legacy GPT input", { provider: "openai", modelId: "gpt-4" });
const warmCl100kCompleted = performance.now();
if (firstO200k.method !== "o200k_base" || warmO200k.method !== "o200k_base") throw new Error("o200k benchmark used an unexpected tokenizer");
if (firstCl100k.method !== "cl100k_base" || warmCl100k.method !== "cl100k_base") throw new Error("cl100k benchmark used an unexpected tokenizer");
writeJson({
	moduleImportMs: imported - started,
	firstO200kMs: firstO200kCompleted - imported,
	warmO200kMs: warmO200kCompleted - firstO200kCompleted,
	firstCl100kMs: firstCl100kCompleted - warmO200kCompleted,
	warmCl100kMs: warmCl100kCompleted - firstCl100kCompleted,
});
