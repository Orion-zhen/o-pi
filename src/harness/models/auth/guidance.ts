import { join } from "node:path";
import { installationRoot } from "../../platform/installation.ts";

function loginHelp() {
	return `Use /login to log into a provider via OAuth or API key. See:\n  ${join(installationRoot(), "docs/reference/harness/models/configuration.md")}`;
}
export const formatNoModelSelectedMessage = () => `No model selected.\n\n${loginHelp()}\n\nThen use /model to select a model.`;
export const formatNoApiKeyFoundMessage = (provider: string) => `No API key found for ${provider === "unknown" ? "the selected model" : provider}.\n\n${loginHelp()}`;
