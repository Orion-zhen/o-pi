import path from "node:path";
import { fileURLToPath } from "node:url";

declare const OPI_PACKAGED: "binary" | "directory";
export const packaging = typeof OPI_PACKAGED === "undefined" ? "source" : OPI_PACKAGED;

/** 只有打包产物读取入口设置的资源目录。源码始终使用当前仓库。 */
export const packagedResourceDir = packaging === "source" ? undefined : process.env.PI_OPI_RESOURCE_DIR;
export const embeddedResourceDir = packaging === "binary" ? packagedResourceDir : undefined;

export function installationRoot(): string {
	return packagedResourceDir ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
}

export function defaultAgentConfigPath(fileName: string): string {
	return path.join(installationRoot(), "agent", "defaults", fileName);
}

export function agentSchemaPath(fileName: string): string {
	return path.join(installationRoot(), "agent", "schemas", fileName);
}
