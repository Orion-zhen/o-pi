import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { normalizePath, type Plugin } from "vite";
import { welcomeCharacter, welcomeReveal } from "./svg.ts";

export function welcomeSvg(): Plugin {
	const character = normalizePath(fileURLToPath(new URL("../../assets/welcome/character.svg", import.meta.url)));
	const reveal = normalizePath(fileURLToPath(new URL("../../assets/welcome/reveal.svg", import.meta.url)));
	return {
		name: "welcome-svg",
		enforce: "pre",
		load: {
			filter: { id: /\.svg\?welcome$/ },
			async handler(id) {
				const file = id.slice(0, -"?welcome".length);
				const compile = file === character ? welcomeCharacter : file === reveal ? welcomeReveal : undefined;
				if (!compile) return;
				this.addWatchFile(file);
				return { code: `export default ${JSON.stringify(compile(await readFile(file, "utf8")))};`, map: null };
			},
		},
	};
}
