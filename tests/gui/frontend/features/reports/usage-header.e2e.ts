import { expect, test } from "@playwright/test";
import { openUsage } from "./open-usage.ts";
import { sessionSnapshot } from "../../../../helpers/snapshot-fixture.ts";
import { replayTranscript } from "../../../helpers/transcript-live-fixture.ts";
import { usageReport } from "../../../../helpers/report-fixtures.ts";

test("档位紧随服务商标题，窄屏长档位左对齐换行", async ({ page }) => {
	const channel = await replayTranscript(page, sessionSnapshot());
	try {
		await expect(page.getByRole("button", { name: "测试会话", exact: true })).toBeVisible();
		const providers = usageReport.providers.map(provider => provider.id === "anthropic" && provider.kind === "plan"
			? { ...provider, plan: "Enterprise Workspace Subscription for Teams" } : provider);
		await openUsage(page, { ...usageReport, providers });
		const header = page.getByRole("region", { name: "Claude", exact: true }).locator("header");
		for (const width of [1200, 320]) {
			await page.setViewportSize({ width, height: 844 });
			await expect.poll(() => header.evaluate(element => {
				const title = element.querySelector("h3");
				const subtitle = element.querySelector(".usage-provider-subtitle");
				if (!title || !subtitle) throw new Error("未找到服务商标题或套餐档位");
				const name = title.getBoundingClientRect(), tier = subtitle.getBoundingClientRect();
				const gap = parseFloat(getComputedStyle(element).columnGap);
				return {
					followsTitle: Math.abs(tier.left - name.right - gap) < 1 && tier.top < name.bottom,
					wrappedAtStart: tier.top >= name.bottom && Math.abs(tier.left - name.left) < 1,
					noOverflow: element.scrollWidth <= element.clientWidth,
				};
			})).toEqual({ followsTitle: width === 1200, wrappedAtStart: width === 320, noOverflow: true });
		}
	} finally { channel.close(); }
});
