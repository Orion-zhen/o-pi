import { expect, it } from "vitest";
import { hostSite } from "../../../../src/harness/workspace/site.ts";
import { loadApprovalGateConfig } from "../../../../src/harness/tools/approval/config.ts";
import { useTestConfigs } from "../../../helpers/lifecycle.ts";

useTestConfigs();

it("未提供用户覆盖时可以加载随包审批配置", async () => {
	await expect(loadApprovalGateConfig(hostSite)).resolves.toBeDefined();
});
