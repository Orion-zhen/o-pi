import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough/parseOnly";
import type { PluggableList } from "unified";
import { remarkMath } from "./remark-math.ts";

export const markdownPlugins: PluggableList = [
	[remarkGfm, { singleTilde: false }],
	remarkCjkFriendly,
	[remarkCjkFriendlyGfmStrikethrough, { singleTilde: false }],
	remarkMath,
];
