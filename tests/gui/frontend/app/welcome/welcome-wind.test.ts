import { expect, it } from "vitest";
import character from "../../../../../assets/welcome/character.svg?welcome";
import { windDuration } from "../../../../../src/gui/frontend/app/welcome/welcome-wind.ts";
import { createWindPath } from "../../../../../src/gui/frontend/app/welcome/welcome-wind-path.ts";

it("吹风改变头发和衣袖的轮廓，结束后恢复原姿态", () => {
	for (const { id, paints } of character) {
		if (id !== "hair" && id !== "left-sleeve" && id !== "right-sleeve") continue;
		const base = paints.map(({ d }) => d);
		const paths = base.map((d) => createWindPath(d, id));
		expect(paths.map((sample) => sample(1.825, 1))).not.toEqual(base);
		expect(paths.map((sample) => sample(windDuration, 1))).toEqual(base);
	}
});
