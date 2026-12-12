import { expect, it } from "vitest";
import { resumeHint } from "../../../src/tui/shell/remote-resume.ts";

it("退出提示保留远程目标、会话和启动选项，引用含空格的目录", () => {
	expect(resumeHint(["--ssh", "devbox:/srv/my project"], "abc", ["--offline"]))
		.toBe("opi --ssh 'devbox:/srv/my project' --session abc --offline");
});
