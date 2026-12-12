import { readFileSync } from "node:fs";
import { parse } from "jsonc-parser";

import type { WebToolsConfig } from "../../../../src/harness/tools/web/config-types.ts";
import { normalizeDomains } from "../../../../src/harness/tools/web/search-providers/query.ts";

export function defaultWebToolsConfig(): WebToolsConfig {
	const { network, websearch, webfetch } = parse(readFileSync(new URL("../../../../agent/defaults/web-tools.jsonc", import.meta.url), "utf8")) as WebToolsConfig;
	websearch.include_domains = normalizeDomains(websearch.include_domains);
	websearch.exclude_domains = normalizeDomains(websearch.exclude_domains);
	return { network, websearch, webfetch };
}
