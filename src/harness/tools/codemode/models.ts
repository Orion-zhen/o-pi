import type { AnyModel, ClassifierContext, ImagesContext, ImagesOptions, ModelType, ModelTypeMap, Usage } from "@earendil-works/pi-ai";
import type { CodemodeTool } from "@earendil-works/pi-codemode";
import { CODEMODE_DOCS_PATH, type CodemodeNestedCall, type CodemodeModelRuntime } from "./tool.ts";
import { truncateText } from "../../platform/text/truncate.ts";
const ERROR_PREVIEW_CHARS = 500;

const MAX_CONCURRENT_MODEL_CALLS = 4;
const MODEL_TYPES: ReadonlySet<string> = new Set<ModelType>(["chat", "image", "classifier"]);

function toModelType(value: unknown): ModelType {
	if (typeof value === "string" && MODEL_TYPES.has(value)) return value as ModelType;
	throw new Error(`Unknown model type ${JSON.stringify(value)}. Use "chat", "image", or "classifier".`);
}

function toProvider(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") throw new Error("provider must be a string");
	return value;
}

function toModelInfo(model: AnyModel): Record<string, unknown> {
	const info: Record<string, unknown> = { ...model };
	delete info.headers;
	return info;
}

function withArticle(word: string): string {
	return `${/^[aeiou]/.test(word) ? "an" : "a"} ${word}`;
}

type ScriptValue = { readonly [key: string]: unknown } | null | undefined;

function describeValue(value: unknown): string {
	if (value === undefined || value === null) return String(value);
	if (Array.isArray(value)) return value.length === 0 ? "an empty array" : "an array";
	if (typeof value === "object") {
		const keys = Object.keys(value);
		if (keys.length === 0) return "{}";
		return `{ ${keys.slice(0, 6).join(", ")}${keys.length > 6 ? ", ..." : ""} }`;
	}
	return typeof value === "string" ? "a string" : `a ${typeof value}`;
}

const CLASSIFIER_CONTEXT_SHAPE =
	'{ state: { ... }, images?: [{ type: "image", data: <base64>, mimeType }], questions: { <id>: { type: "choice", instructions, criteria: { <label>: <meaning> } } | { type: "score", instructions, criteria: [<lowest level>, ..., <highest level>] } | { type: "bool", instructions, criteria: { true: <meaning>, false: <meaning> } } } }';

function checkClassifierContext(context: unknown): ClassifierContext {
	const fail = (problem: string) =>
		new Error(
			`models.classify() ${problem}. Expected context: ${CLASSIFIER_CONTEXT_SHAPE}. See "Classify" in ${CODEMODE_DOCS_PATH}.`,
		);
	if (typeof context !== "object" || context === null || Array.isArray(context)) {
		throw fail(`expects a context object as its second argument, got ${describeValue(context)}`);
	}
	const { state, images, questions } = context as Record<string, unknown>;
	if (typeof state !== "object" || state === null || Array.isArray(state)) {
		throw fail(`context.state must be an object, got ${describeValue(state)}`);
	}
	if (images !== undefined) {
		if (!Array.isArray(images)) throw fail(`context.images must be an array, got ${describeValue(images)}`);
		images.forEach((image: ScriptValue, index) => {
			if (image?.type !== "image" || typeof image.data !== "string" || typeof image.mimeType !== "string") {
				throw fail(`context.images[${index}] must be an image block, got ${describeValue(image)}`);
			}
		});
	}
	if (
		typeof questions !== "object" ||
		questions === null ||
		Array.isArray(questions) ||
		Object.keys(questions).length === 0
	) {
		throw fail(`context.questions must map question IDs to questions, got ${describeValue(questions)}`);
	}
	const isStrings = (values: unknown[]) => values.length > 0 && values.every((value) => typeof value === "string");
	for (const [id, question] of Object.entries(questions)) {
		const at = `context.questions.${id}`;
		if (typeof question !== "object" || question === null || Array.isArray(question)) {
			throw fail(`${at} must be a question object, got ${describeValue(question)}`);
		}
		const { type, instructions, criteria } = question as Record<string, unknown>;
		if (typeof instructions !== "string") throw fail(`${at}.instructions must be a string`);
		if (type === "choice") {
			if (
				typeof criteria !== "object" ||
				criteria === null ||
				Array.isArray(criteria) ||
				!isStrings(Object.values(criteria))
			) {
				throw fail(`${at} is a "choice" question, so criteria must map each label to its meaning`);
			}
		} else if (type === "score") {
			if (!Array.isArray(criteria) || !isStrings(criteria)) {
				throw fail(`${at} is a "score" question, so criteria must list the levels as strings, lowest first`);
			}
		} else if (type === "bool") {
			const labels = criteria as ScriptValue;
			if (typeof labels?.true !== "string" || typeof labels.false !== "string") {
				throw fail(`${at} is a "bool" question, so criteria must be { true: string, false: string }`);
			}
		} else {
			throw fail(`${at}.type must be "choice", "score", or "bool", got ${JSON.stringify(type)}`);
		}
	}
	return context as ClassifierContext;
}

function checkImagesContext(context: unknown): ImagesContext {
	const fail = (problem: string) =>
		new Error(
			`models.generateImages() ${problem}. Expected context: { input: [{ type: "text", text: <prompt> }, ...optional { type: "image", data: <base64>, mimeType } references] }. See "Generate images" in ${CODEMODE_DOCS_PATH}.`,
		);
	if (typeof context !== "object" || context === null || Array.isArray(context)) {
		throw fail(`expects a context object as its second argument, got ${describeValue(context)}`);
	}
	const { input } = context as Record<string, unknown>;
	if (!Array.isArray(input) || input.length === 0) {
		throw fail(`context.input must be a non-empty array of blocks, got ${describeValue(input)}`);
	}
	input.forEach((block: ScriptValue, index) => {
		if (block?.type === "text" && typeof block.text === "string") return;
		if (block?.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string") return;
		throw fail(`context.input[${index}] must be a text or image block, got ${describeValue(block)}`);
	});
	return context as ImagesContext;
}

type CodemodeImagesOptions = Pick<ImagesOptions, "aspectRatio" | "size">;

const IMAGES_OPTION_KEYS = new Set(["aspectRatio", "size"]);

function checkImagesOptions(options: unknown): CodemodeImagesOptions | undefined {
	if (options === undefined || options === null) return undefined;
	const fail = (problem: string) =>
		new Error(
			`models.generateImages() ${problem}. Expected options: { aspectRatio?, size? }. See "Generate images" in ${CODEMODE_DOCS_PATH}.`,
		);
	if (typeof options !== "object" || Array.isArray(options)) {
		throw fail(`expects an options object as its third argument, got ${describeValue(options)}`);
	}
	const record = options as Record<string, unknown>;
	const unknownKey = Object.keys(record).find((key) => !IMAGES_OPTION_KEYS.has(key));
	if (unknownKey !== undefined) throw fail(`does not accept options.${unknownKey}`);
	const checked: CodemodeImagesOptions = {};
	if (record.aspectRatio !== undefined) {
		if (typeof record.aspectRatio !== "string" || record.aspectRatio.trim().length === 0) {
			throw fail(`options.aspectRatio must be a non-empty string, got ${describeValue(record.aspectRatio)}`);
		}
		checked.aspectRatio = record.aspectRatio.trim();
	}
	if (record.size !== undefined) {
		if (typeof record.size !== "string" || record.size.trim().length === 0) {
			throw fail(`options.size must be a non-empty string, got ${describeValue(record.size)}`);
		}
		checked.size = record.size.trim();
	}
	return Object.keys(checked).length > 0 ? checked : undefined;
}

interface ModelCallResult {
	stopReason: "stop" | "error" | "aborted";
	errorMessage?: string;
	usage?: Usage;
}

function createLimiter(limit: number): <T>(run: () => Promise<T>) => Promise<T> {
	let active = 0;
	const waiting: (() => void)[] = [];
	return async (run) => {
		if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
		active++;
		try {
			return await run();
		} finally {
			active--;
			waiting.shift()?.();
		}
	};
}

export function createModelGlobals(
	models: CodemodeModelRuntime,
	toolCallId: string,
	sessionId: string | undefined,
	calls: CodemodeNestedCall[],
	publish: () => void,
	addUsage: (usage: Usage) => void,
	addGeneratedImages: (count: number) => void,
): CodemodeTool[] {
	const limit = createLimiter(MAX_CONCURRENT_MODEL_CALLS);
	let callCount = 0;

	const runModelCall = async <TType extends "classifier" | "image", TContext, TResult extends ModelCallResult>(
		name: string,
		type: TType,
		[model, context]: unknown[],
		checkContext: (context: unknown) => TContext,
		run: (resolved: ModelTypeMap[TType], context: TContext) => Promise<TResult>,
	): Promise<TResult> => {
		const listHint = `List the ${type} models you can use with models.getAvailableOfType("${type}").`;
		const given = model as ScriptValue;
		if (typeof given?.provider !== "string" || typeof given.id !== "string") {

			const undefinedHint =
				model === undefined || model === null
					? " models.getModelOfType() returns undefined for an unknown provider or id."
					: "";
			throw new Error(
				`${name}() expects ${withArticle(type)} model as its first argument, got ${describeValue(model)}.${undefinedHint} ${listHint}`,
			);
		}
		const provider = given.provider;
		const id = given.id;
		const ref = `${provider}/${id}`;
		const resolved = models.getModelOfType(type, provider, id);
		if (!resolved) {
			const actualType = [...MODEL_TYPES].find(
				(other) => other !== type && models.getModelOfType(other as ModelType, provider, id) !== undefined,
			);
			throw new Error(
				actualType
					? `"${ref}" is ${withArticle(actualType)} model, not ${withArticle(type)} model. ${listHint}`
					: `Unknown ${type} model "${ref}". ${listHint}`,
			);
		}
		const checked = checkContext(context);

		const record: CodemodeNestedCall = {
			id: `${toolCallId}/${name}/${++callCount}`,
			name,
			args: `${resolved.provider}/${resolved.id}`,
			status: "running",
		};
		calls.push(record);
		publish();
		const startedAt = performance.now();
		const result = await limit(() => run(resolved, checked));
		record.durationMs = performance.now() - startedAt;
		record.status = result.stopReason === "stop" ? "ok" : result.stopReason === "aborted" ? "cancelled" : "error";
		if (result.errorMessage) record.error = truncateText(result.errorMessage, ERROR_PREVIEW_CHARS);
		if (result.usage) {
			record.cost = result.usage.cost.total;
			addUsage(result.usage);
		}
		publish();
		return result;
	};
	const implementations: Record<string, CodemodeTool["execute"]> = {
		"models.getModelsOfType": (args) => {
			const [type, provider] = args as unknown[];
			return models.getModelsOfType(toModelType(type), toProvider(provider)).map(toModelInfo);
		},
		"models.getAvailableOfType": async (args, { signal }) => {
			const [type, provider] = args as unknown[];
			const available = await models.getAvailableOfType(toModelType(type), toProvider(provider), { signal });
			return available.map(toModelInfo);
		},
		"models.getModelOfType": (args) => {
			const [type, provider, id] = args as unknown[];
			if (typeof provider !== "string" || typeof id !== "string") {
				throw new Error(
					`models.getModelOfType(type, provider, id) expects three strings, got (${(args as unknown[]).map(describeValue).join(", ")}). The provider and the id are separate arguments, for example models.getModelOfType("classifier", "typesafe", "jev-latest").`,
				);
			}
			const model = models.getModelOfType(toModelType(type), provider, id);
			return model === undefined ? undefined : toModelInfo(model);
		},
		"models.classify": (args, { signal }) =>
			runModelCall("models.classify", "classifier", args as unknown[], checkClassifierContext, (resolved, context) =>
				models.classify(resolved, context, { signal, ...(sessionId ? { sessionId } : {}) }),
			),
		"models.generateImages": (args, { signal }) => {
			const [, , rawOptions] = args as unknown[];
			return runModelCall(
				"models.generateImages",
				"image",
				args as unknown[],
				(context) => ({ context: checkImagesContext(context), options: checkImagesOptions(rawOptions) }),
				async (resolved, { context, options }) => {
					const result = await models.generateImages(resolved, context, {
						...options,
						signal,
						...(sessionId ? { sessionId } : {}),
					});
					addGeneratedImages(result.output.filter((block) => block.type === "image").length);
					return result;
				},
			);
		},
	};
	return Object.entries(implementations).map(([name, execute]) => ({ name, spread: true, execute }));
}
