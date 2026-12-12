import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { welcomeSvg } from "./scripts/welcome/plugin.ts";

export default defineConfig({
	plugins: [welcomeSvg()],
	resolve: { alias: { "@": fileURLToPath(new URL("./src/gui/frontend", import.meta.url)) } },
	test: {
		env: { OPI_NO_NOTIFICATIONS: "1" },
		testTimeout: 15_000,
		setupFiles: ["./tests/helpers/worker-setup.ts"],
		...(process.env.OPI_TEST_PI === "1"
			? { include: ["tests/pi/**/*.test.ts"] }
			: { exclude: ["**/node_modules/**", "**/.git/**", "o-pet/**", "tests/pi/**"] }),
		coverage: {
			provider: "v8",
			include: ["src/**/*.ts"],
			reporter: ["text", "json-summary"],
			thresholds: {
				statements: 80,
				branches: 68,
				functions: 85,
				lines: 85,
			},
		},
	},
});
