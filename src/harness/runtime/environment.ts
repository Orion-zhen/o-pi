import { EventEmitter } from "node:events";
import { bedrockProviderModule } from "@earendil-works/pi-ai/bedrock-provider";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { setBedrockProviderModule } from "@earendil-works/pi-ai/compat";

// 不向子进程传递终端恢复令牌。
delete process.env.OSC7577_TOKEN;
EventEmitter.defaultMaxListeners = 20;
process.env.PI_CODING_AGENT = "true";
process.env.PI_CACHE_RETENTION ??= "long";
process.env.AI_AGENT = "pi";
registerBunOAuthFlows();
setBedrockProviderModule(bedrockProviderModule);
