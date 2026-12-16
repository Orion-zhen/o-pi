import { statSync } from "node:fs";
import { hasRemoteSessionResources } from "../harness/workspace/trust/remote.ts";

export function hasRemoteTrustResources(root: string): boolean {
	if (!statSync(root).isDirectory()) throw new Error(`Not a workspace directory: ${root}`);
	return hasRemoteSessionResources(root, "worker");
}
