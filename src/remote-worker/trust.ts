import { statSync } from "node:fs";
import { hasRemoteSessionResources } from "../harness/project-resources/trust.ts";

export function hasRemoteTrustResources(root: string): boolean {
	if (!statSync(root).isDirectory()) throw new Error(`Not a workspace directory: ${root}`);
	return hasRemoteSessionResources(root, "worker");
}
