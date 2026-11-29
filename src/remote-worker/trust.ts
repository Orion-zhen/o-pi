import { statSync } from "node:fs";
import { findAncestorDirectory, projectAgentsDir, remoteFileToolsConfigPath, remoteResourceDirs } from "../harness/project-resources/paths.ts";
import { hasPiResources, resourceExists } from "../harness/project-resources/trust.ts";

export async function hasRemoteTrustResources(root: string): Promise<boolean> {
	if (!statSync(root).isDirectory()) throw new Error(`Not a workspace directory: ${root}`);
	if (hasPiResources(root, false)) return true;
	const { skills, prompts } = await remoteResourceDirs(root);
	if (skills.some(resourceExists) || prompts.some(resourceExists)) return true;
	if (await findAncestorDirectory(root, projectAgentsDir)) return true;
	const config = await remoteFileToolsConfigPath(root);
	return config !== undefined && resourceExists(config);
}
