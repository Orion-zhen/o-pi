import { statSync } from "node:fs";
import { hasTrustRequiringProjectResources } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/trust-manager.js";

export function hasRemoteTrustResources(root: string): boolean {
	if (!statSync(root).isDirectory()) throw new Error(`Not a workspace directory: ${root}`);
	return hasTrustRequiringProjectResources(root);
}
