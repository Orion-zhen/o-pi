import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { welcomeSvg } from "./scripts/welcome/plugin.ts";

const nativeSession = [
	"tests/tui/**/*.test.ts", "tests/cli/*.test.ts",
	"tests/harness/subagent/*.test.ts", "tests/harness/remote-workspaces/*.test.ts",
	"tests/harness/model-services/*.test.ts", "tests/harness/extensions/system-prompt-session.test.ts",
	"tests/gui/host/config/model-services.test.ts",
	"tests/gui/host/session/*.test.ts", "tests/harness/runtime/local-session.test.ts",
];
const excluded = ["**/node_modules/**", "**/.git/**", "o-pet/**"];

export default defineConfig({
	plugins: [welcomeSvg()],
	resolve: { alias: { "@": fileURLToPath(new URL("./src/gui/frontend", import.meta.url)) } },
	test: {
		env: { OPI_NO_NOTIFICATIONS: "1" },
		testTimeout: 15_000,
		setupFiles: ["./tests/helpers/worker-setup.ts"],
		projects: [
			{ extends: true, test: { name: "repo", exclude: [...excluded, ...nativeSession] } },
			{ extends: true, test: { name: "native-session", include: nativeSession, alias: [{
				find: /^(?:.*\/)?@earendil-works\/pi-coding-agent(?:\/.*)?$/,
				replacement: fileURLToPath(new URL("./tests/fixtures/pi-migration/forbidden-sdk.ts", import.meta.url)),
			}] } },
		],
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
