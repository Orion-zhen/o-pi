import type { AnyModel, ClassifierContext, ImagesContext, ImagesOptions, ModelType, ModelTypeMap, Usage } from "@earendil-works/pi-ai";
import type { CodemodeTool, CodemodeToolContext } from "@earendil-works/pi-codemode";
import pLimit from "p-limit";
import { isRecord } from "../../platform/record.ts";
import { combineUsage } from "../../models/requests/usage.ts";
import { CODEMODE_DOCS_PATH, type CodemodeNestedCall, type ScriptContext } from "./tool.ts";
import { truncateText } from "../../platform/text/truncate.ts";

const ERROR_PREVIEW_CHARS = 500;
const MAX_CONCURRENT_MODEL_CALLS = 4;
const MODEL_TYPES = ["chat", "image", "classifier"] as const;

function toModelType(value: unknown): ModelType {
	const type = MODEL_TYPES.find(type => type === value);
	if (type) return type;
	throw new Error(`Unknown model type ${JSON.stringify(value)}. Use "chat", "image", or "classifier".`);
}

function toProvider(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") throw new Error("provider must be a string");
	return value;
}

function toModelInfo(model: AnyModel): Record<string, unknown> {
	const { headers: _headers, ...info } = model;
	return info;
}

function withArticle(word: string): string {
	return `${/^[aeiou]/.test(word) ? "an" : "a"} ${word}`;
}

function isImageBlock(block: unknown): boolean {
	return isRecord(block) && block.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string";
}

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

function contextObject(context: unknown, fail: (problem: string) => Error) {
	if (!isRecord(context)) throw fail(`expects a context object as its second argument, got ${describeValue(context)}`);
	return context;
}

function checkClassifierContext(context: unknown): ClassifierContext {
	const fail = (problem: string) =>
		new Error(
			`models.classify() ${problem}. Expected context: ${CLASSIFIER_CONTEXT_SHAPE}. See "Classify" in ${CODEMODE_DOCS_PATH}.`,
		);
	const { state, images, questions } = contextObject(context, fail);
	if (!isRecord(state)) {
		throw fail(`context.state must be an object, got ${describeValue(state)}`);
	}
	if (images !== undefined) {
		if (!Array.isArray(images)) throw fail(`context.images must be an array, got ${describeValue(images)}`);
		images.forEach((image: unknown, index) => {
			if (!isImageBlock(image)) {
				throw fail(`context.images[${index}] must be an image block, got ${describeValue(image)}`);
			}
		});
	}
	if (!isRecord(questions) || Object.keys(questions).length === 0) {
		throw fail(`context.questions must map question IDs to questions, got ${describeValue(questions)}`);
	}
	const isStrings = (values: unknown[]) => values.length > 0 && values.every((value) => typeof value === "string");
	for (const [id, question] of Object.entries(questions)) {
		const at = `context.questions.${id}`;
		if (!isRecord(question)) {
			throw fail(`${at} must be a question object, got ${describeValue(question)}`);
		}
		const { type, instructions, criteria } = question;
		if (typeof instructions !== "string") throw fail(`${at}.instructions must be a string`);
		if (type === "choice") {
			if (!isRecord(criteria) || !isStrings(Object.values(criteria))) {
				throw fail(`${at} is a "choice" question, so criteria must map each label to its meaning`);
			}
		} else if (type === "score") {
			if (!Array.isArray(criteria) || !isStrings(criteria)) {
				throw fail(`${at} is a "score" question, so criteria must list the levels as strings, lowest first`);
			}
		} else if (type === "bool") {
			if (!isRecord(criteria) || typeof criteria.true !== "string" || typeof criteria.false !== "string") {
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
	const { input } = contextObject(context, fail);
	if (!Array.isArray(input) || input.length === 0) {
		throw fail(`context.input must be a non-empty array of blocks, got ${describeValue(input)}`);
	}
	input.forEach((block: unknown, index) => {
		if (isRecord(block) && block.type === "text" && typeof block.text === "string") return;
		if (isImageBlock(block)) return;
		throw fail(`context.input[${index}] must be a text or image block, got ${describeValue(block)}`);
	});
	return context as ImagesContext;
}

type CodemodeImagesOptions = Pick<ImagesOptions, "aspectRatio" | "size">;

const IMAGES_OPTION_KEYS = ["aspectRatio", "size"] as const;

function checkImagesOptions(options: unknown): CodemodeImagesOptions | undefined {
	if (options === undefined || options === null) return undefined;
	const fail = (problem: string) =>
		new Error(
			`models.generateImages() ${problem}. Expected options: { aspectRatio?, size? }. See "Generate images" in ${CODEMODE_DOCS_PATH}.`,
		);
	if (!isRecord(options)) {
		throw fail(`expects an options object as its third argument, got ${describeValue(options)}`);
	}
	const unknownKey = Object.keys(options).find(key => !IMAGES_OPTION_KEYS.some(field => field === key));
	if (unknownKey !== undefined) throw fail(`does not accept options.${unknownKey}`);
	const checked: CodemodeImagesOptions = {};
	for (const key of IMAGES_OPTION_KEYS) {
		const value = options[key];
		if (value === undefined) continue;
		if (typeof value !== "string" || !value.trim()) throw fail(`options.${key} must be a non-empty string, got ${describeValue(value)}`);
		checked[key] = value.trim();
	}
	return Object.keys(checked).length > 0 ? checked : undefined;
}

interface ModelCallResult {
	stopReason: "stop" | "error" | "aborted";
	errorMessage?: string;
	usage?: Usage;
}

export function createModelGlobals(
	{ modelRegistry: models, sessionManager }: ScriptContext,
	toolCallId: string,
	calls: CodemodeNestedCall[],
	publish: () => void,
) {
	const sessionId = sessionManager.getSessionId();
	const summary: { usage?: Usage; generatedImages: number } = { generatedImages: 0 };
	const limit = pLimit(MAX_CONCURRENT_MODEL_CALLS);
	let callCount = 0;

	const runModelCall = async <TType extends "classifier" | "image", TContext, TResult extends ModelCallResult>(
		name: string,
		type: TType,
		[model, context]: unknown[],
		checkContext: (context: unknown) => TContext,
		run: (resolved: ModelTypeMap[TType], context: TContext) => Promise<TResult>,
	): Promise<TResult> => {
		const listHint = `List the ${type} models you can use with models.getAvailableOfType("${type}").`;
		if (!isRecord(model) || typeof model.provider !== "string" || typeof model.id !== "string") {
			const undefinedHint =
				model === undefined || model === null
					? " models.getModelOfType() returns undefined for an unknown provider or id."
					: "";
			throw new Error(
				`${name}() expects ${withArticle(type)} model as its first argument, got ${describeValue(model)}.${undefinedHint} ${listHint}`,
			);
		}
		const { provider, id } = model;
		const ref = `${provider}/${id}`;
		const resolved = models.getModelOfType(type, provider, id);
		if (!resolved) {
			const actualType = MODEL_TYPES.find(
				(other) => other !== type && models.getModelOfType(other, provider, id) !== undefined,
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
			summary.usage = summary.usage ? combineUsage(summary.usage, result.usage) : result.usage;
		}
		publish();
		return result;
	};
	const implementations: Record<string, (args: unknown[], context: CodemodeToolContext) => unknown> = {
		"models.getModelsOfType": ([type, provider]) =>
			models.getModelsOfType(toModelType(type), toProvider(provider)).map(toModelInfo),
		"models.getAvailableOfType": async ([type, provider], { signal }) => {
			const available = await models.getAvailableOfType(toModelType(type), toProvider(provider), { signal });
			return available.map(toModelInfo);
		},
		"models.getModelOfType": (args) => {
			const [type, provider, id] = args;
			if (typeof provider !== "string" || typeof id !== "string") {
				throw new Error(
					`models.getModelOfType(type, provider, id) expects three strings, got (${args.map(describeValue).join(", ")}). The provider and the id are separate arguments, for example models.getModelOfType("classifier", "typesafe", "jev-latest").`,
				);
			}
			const model = models.getModelOfType(toModelType(type), provider, id);
			return model === undefined ? undefined : toModelInfo(model);
		},
		"models.classify": (args, { signal }) =>
			runModelCall("models.classify", "classifier", args, checkClassifierContext, (resolved, context) =>
				models.classify(resolved, context, { signal, sessionId }),
			),
		"models.generateImages": (args, { signal }) => {
			const [, , rawOptions] = args;
			return runModelCall(
				"models.generateImages",
				"image",
				args,
				(context) => ({ context: checkImagesContext(context), options: checkImagesOptions(rawOptions) }),
				async (resolved, { context, options }) => {
					const result = await models.generateImages(resolved, context, {
						...options,
						signal,
						sessionId,
					});
					summary.generatedImages += result.output.filter(block => block.type === "image").length;
					return result;
				},
			);
		},
	};
	const globals: CodemodeTool[] = Object.entries(implementations).map(([name, execute]) => ({ name, spread: true, execute }));
	return { globals, summary };
}
