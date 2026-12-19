import { Type } from "typebox";
import { READ_RANGE_PATTERN } from "../../platform/text/read-ranges.ts";

function scope(description: string) {
	return Type.Optional(Type.Array(Type.String({ minLength: 1 }), { minItems: 1, description }));
}

function ranges(label: string) {
	return Type.Optional(Type.String({
		minLength: 1, pattern: READ_RANGE_PATTERN,
		description: `${label} ranges: N, N-M, or N-, supports multiple comma-separated ranges; 1-based inclusive.`,
	}));
}

export const fileParameters = {
	find: Type.Object({
		query: Type.String({
			minLength: 1, maxLength: 512,
			description: "fzf query: spaces AND; | OR; ' exact; ^ prefix; $ suffix; ! inverse.",
		}),
		path: scope("Search roots; OR/union scope; default workspace."),
		glob: Type.Optional(Type.String({ minLength: 1, description: "Candidate path glob relative to each scope." })),
	}, { additionalProperties: false }),
	grep: Type.Object({
		query: Type.String({ minLength: 1, description: "Case-sensitive line query." }),
		mode: Type.Optional(Type.Union([Type.Literal("regex"), Type.Literal("literal")], {
			default: "regex", description: "ECMAScript regex or exact text.",
		})),
		path: scope("File or directory scopes; OR/union scope; default workspace."),
		glob: Type.Optional(Type.String({
			minLength: 1,
			description: "Relative to each scope; without / matches basenames recursively; use a path pattern such as src/**/*.ts for scoped paths.",
		})),
	}, { additionalProperties: false }),
	read: Type.Object({
		path: Type.String({ description: "Text, image or PDF file path." }),
		lines: ranges("Text line"),
		pages: ranges("PDF page"),
	}, { additionalProperties: false }),
	write: Type.Object({
		path: Type.String({ minLength: 1, description: "Destination path." }),
		content: Type.String(),
	}, { additionalProperties: false }),
	edit: Type.Object({
		path: Type.String({ minLength: 1, description: "Previously read or written file." }),
		edits: Type.Array(Type.Object({
			old: Type.String({
				minLength: 1, description: "Exact original text (LF = CRLF). Unique unless replace_all is true.",
			}),
			new: Type.String({ description: "Replacement text. LF/CRLF adapt to the file." }),
			replace_all: Type.Optional(Type.Boolean({ default: false, description: "Replace ALL old matches." })),
		}, { additionalProperties: false }), {
			minItems: 1, description: "Non-overlapping replacements against original content.",
		}),
	}, { additionalProperties: false }),
};
