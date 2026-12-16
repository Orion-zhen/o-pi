// Pi 的包入口未导出这些文件读写接口。仅兼容性测试直接使用安装包中的实现。
export { AuthStorage } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/auth-storage.js";
export * as mcp from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
export { McpOAuthCredentialStore } from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/oauth.js";
