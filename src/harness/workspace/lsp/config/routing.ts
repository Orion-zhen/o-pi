import path from "node:path";
import picomatch from "picomatch";

import { ConfigError } from "../../../config/loader.ts";
import type { LspServerConfig } from "../types.ts";

type LanguageMatcher = (relativePath: string) => string | undefined;
const compiledServers = new WeakMap<LspServerConfig, LanguageMatcher>();

export class AmbiguousLspRoute extends Error {}

export function compileServerRoutes(server: LspServerConfig, configPath: string): LanguageMatcher {
	const cached = compiledServers.get(server);
	if (cached) return cached;
	const routes = server.routes.map(({ languageId, selectors }) => ({
		languageId, matchers: selectors.map(selector => compileSelector(selector, languageId)),
	}));
	const match: LanguageMatcher = relativePath => {
		let language: string | undefined;
		for (const { languageId, matchers } of routes) {
			if (!matchers.some(matcher => matcher(relativePath))) continue;
			if (language !== undefined) throw new AmbiguousLspRoute(
				`LSP server "${server.id}" routes "${relativePath}" to both "${language}" and "${languageId}"`,
			);
			language = languageId;
		}
		return language;
	};
	compiledServers.set(server, match);
	return match;

	function compileSelector(selector: string, languageId: string) {
		const message = `LSP server "${server.id}" has invalid selector ${JSON.stringify(selector)} for "${languageId}"`;
		if (selector.startsWith("/") || selector.startsWith("./") || selector.startsWith("!") || selector.includes("\\")
			|| /^[A-Za-z]:/.test(selector) || selector.split("/").includes("..") || /[?*+@!]\(/.test(selector)) {
			throw new ConfigError(message, { path: configPath });
		}
		const basenameOnly = !selector.includes("/");
		try {
			const matcher = picomatch(selector, { dot: true, nocase: false, noext: true, nonegate: true, strictBrackets: true });
			return (relativePath: string) => matcher(basenameOnly ? path.posix.basename(relativePath) : relativePath);
		} catch (error) {
			if (!(error instanceof SyntaxError)) throw error;
			throw new ConfigError(`${message}: ${error.message}`, { path: configPath });
		}
	}
}
