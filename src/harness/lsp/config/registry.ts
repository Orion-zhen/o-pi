import { AmbiguousLspRoute, compileServerRoutes } from "./routing.ts";
import type { LoadedLspConfig, LspFileRoute, LspServerConfig } from "../types.ts";

/** 按规范化配置查找 server 和文件路由，避免出现第二套筛选规则。 */
export class LspServerRegistry {
	private readonly entries;

	constructor({ config, path }: LoadedLspConfig) {
		this.entries = config.servers.filter(server => server.enabled).map(server => ({ server, match: compileServerRoutes(server, path) }));
	}

	route(relativePath: string): LspFileRoute | undefined {
		const normalized = relativePath.replace(/\\/g, "/").replace(/^\.\//, "");
		const candidates: LspFileRoute[] = [];
		for (const { server, match } of this.entries) {
			const languageId = match(normalized);
			if (languageId !== undefined) candidates.push({ server, languageId });
		}
		const preferred = candidates.filter(candidate => !candidate.server.fallback);
		const routes = preferred.length ? preferred : candidates;
		if (routes.length > 1) throw new AmbiguousLspRoute(
			`LSP path "${relativePath}" matches multiple ${preferred.length ? "" : "fallback "}servers: ${routes.map(({ server }) => server.id).join(", ")}`,
		);
		return routes[0];
	}

	/** 查找 scope 中实际文件会使用的 enabled server，按配置顺序去重。 */
	forPaths(paths: Iterable<string>): LspServerConfig[] {
		const selected = new Set<LspServerConfig>();
		for (const filePath of paths) {
			const route = this.route(filePath);
			if (route !== undefined) selected.add(route.server);
		}
		return this.entries.flatMap(({ server }) => selected.has(server) ? [server] : []);
	}
}
