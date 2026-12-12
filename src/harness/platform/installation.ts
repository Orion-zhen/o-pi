import path from "node:path";

declare const OPI_PACKAGED: "binary" | "directory";
export const packaging = typeof OPI_PACKAGED === "undefined" ? "source" : OPI_PACKAGED;

export function installationRoot(): string {
	if (packaging === "source") return path.resolve(import.meta.dirname, "../../..");
	const root = process.env.PI_OPI_RESOURCE_DIR;
	if (!root) throw new Error("Missing PI_OPI_RESOURCE_DIR in packaged runtime");
	return root;
}

export function guiAssetPath(name: string): string {
	return path.join(installationRoot(), packaging === "source" ? "dist" : "assets", name);
}

export function defaultAgentConfigPath(fileName: string): string {
	return path.join(installationRoot(), "agent", "defaults", fileName);
}

export function agentSchemaPath(fileName: string): string {
	return path.join(installationRoot(), "agent", "schemas", fileName);
}
