import {
	type AnyModel,
	formatUserAgent,
	getModelType,
	isModelType,
	type ModelsStoreEntry,
	type ModelType,
	type Provider,
	type RefreshModelsContext,
} from "@earendil-works/pi-ai";
import { PI_BASELINE_VERSION } from "../../platform/pi-version.ts";
import { isRecord } from "../../platform/record.ts";

const CATALOG_BASE_URL = "https://pi.dev";
const REMOTE_CATALOG_ATTEMPT_TIMEOUT_MS = 4_000;
const REMOTE_CATALOG_REFRESH_INTERVAL_MS = 4 * 60 * 60 * 1000;
const REMOTE_CATALOG_MODEL_TYPES: readonly ModelType[] = ["chat", "image", "classifier"];

function mergeModels(baseline: readonly AnyModel[], dynamic: readonly AnyModel[]): readonly AnyModel[] {
	if (!dynamic.length) return baseline;
	const merged = new Map<string, AnyModel>();
	for (const model of [...baseline, ...dynamic]) merged.set(`${getModelType(model)}\0${model.id}`, model);
	return [...merged.values()];
}

function modelCatalog(provider: Provider) {
	const baseline = provider.getAllModels?.() ?? provider.getModels();
	let all = baseline;
	let chat = provider.getModels();

	// 两种目录都在 SDK 发布时更新，读取时直接返回已筛选的模型。
	function publish(models: readonly AnyModel[]) {
		const next = models.length ? models : baseline;
		if (next === all) return;
		all = next;
		chat = all.filter(model => isModelType(model, "chat"));
	}

	return { baseline, publish, getModels: () => chat, getAllModels: () => all };
}

function parseCatalog(providerId: string, value: unknown): AnyModel[] {
	const entries = Array.isArray(value)
		? value
		: typeof value === "object" && value !== null && "models" in value && Array.isArray(value.models)
			? value.models
			: typeof value === "object" && value !== null
				? Object.values(value)
				: undefined;
	if (!entries) throw new Error(`Invalid model catalog for provider "${providerId}"`);
	return entries
		.filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null && "id" in entry)
		.filter(model => model.type === undefined || REMOTE_CATALOG_MODEL_TYPES.some(type => type === model.type))
		.map((model) => ({ ...model, provider: providerId }) as AnyModel);
}

async function readCatalog(
	providerId: string,
	response: Response,
): Promise<{ models: AnyModel[]; lastModified: number; etag?: string }> {
	const etag = response.headers.get("etag");
	const lastModified = Date.parse(response.headers.get("last-modified") ?? "");
	return {
		models: parseCatalog(providerId, await response.json()),
		lastModified: Number.isNaN(lastModified) ? 0 : lastModified,
		...(etag !== null && { etag }),
	};
}

function isNewer(lastModified: number | undefined, localGeneratedAt: number | undefined): boolean {
	return localGeneratedAt === undefined || (lastModified !== undefined && lastModified > localGeneratedAt);
}

function remoteModels(entry: ModelsStoreEntry | undefined, localGeneratedAt: number | undefined): readonly AnyModel[] {
	return entry && isNewer(entry.lastModified, localGeneratedAt) ? entry.models : [];
}

function transientNetworkError(error: unknown): boolean {
	// Bun 直接提供错误码，Node 的 fetch 将网络错误放在 cause。
	const cause = error instanceof Error ? error.cause ?? error : error;
	return isRecord(cause) && typeof cause.code === "string" &&
		["ECONNRESET", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"].includes(cause.code);
}

async function requestCatalog(providerId: string, signal: AbortSignal, validator?: string): Promise<Response> {
	const url = new URL(`/api/models/providers/${encodeURIComponent(providerId)}`, CATALOG_BASE_URL);
	url.searchParams.set("types", REMOTE_CATALOG_MODEL_TYPES.join(","));
	const headers = { accept: "application/json", "User-Agent": formatUserAgent({ userAgent: "detailed", version: PI_BASELINE_VERSION }),
		...(validator && { "if-none-match": validator }) };
	for (let attempt = 0; ; attempt++) {
		signal.throwIfAborted();
		const timeout = AbortSignal.timeout(REMOTE_CATALOG_ATTEMPT_TIMEOUT_MS);
		let response: Response;
		try {
			response = await fetch(url, { headers, signal: AbortSignal.any([signal, timeout]) });
		} catch (error) {
			signal.throwIfAborted();
			if (attempt === 2 || (!timeout.aborted && !transientNetworkError(error))) throw error;
			continue;
		}
		if (attempt === 2 || ![408, 425, 429, 500, 502, 503, 504].includes(response.status)) return response;
		await response.body?.cancel();
	}
}

type PersonalizeCatalog = (
	catalog: readonly AnyModel[],
	context: RefreshModelsContext,
) => Promise<readonly AnyModel[]>;

export function withRemoteCatalog(
	provider: Provider,
	localGeneratedAt: number | undefined,
): Provider {
	const { baseline, publish, getModels, getAllModels } = modelCatalog(provider);
	return {
		...provider, getModels, getAllModels,
		// pi.dev 提供公共目录，刷新不依赖服务端登录是否过期。
		refreshModelsAuth: "configured",
		refreshModels: async (context) => {
			const stored = context.stored;
			const restored = remoteModels(stored, localGeneratedAt).filter((model) => model.provider === provider.id);
			if (!await context.publish({ update: () => publish(mergeModels(baseline, restored)) })) return;
			if (!context.allowNetwork || context.signal.aborted) return;
			// 缺少 lastModified 的缓存无法用于恢复，必须重新请求。
			if (!context.force && stored?.checkedAt !== undefined && stored.lastModified !== undefined &&
				Date.now() - stored.checkedAt < REMOTE_CATALOG_REFRESH_INTERVAL_MS) return;

			const validator = stored && stored.models.length > 0 ? stored.etag : undefined;
			const response = await requestCatalog(provider.id, context.signal, validator);
			if (context.signal.aborted) return;
			const checkedAt = Date.now();
			if (response.status === 304 && stored) {
				await context.publish({ persist: { ...stored, checkedAt } });
				return;
			}
			if (response.status === 404 || response.status === 501) {
				await context.publish({ persist: { models: stored?.models ?? [], checkedAt, lastModified: 0 } });
				return;
			}
			if (!response.ok) {
				// 暂时失败时保留缓存和 ETag，供下次校验。
				await context.publish({ persist: { ...(stored ?? { models: [] }), checkedAt } });
				throw new Error(`Model catalog request failed for ${provider.id}: ${response.status}`);
			}
			const catalog = await readCatalog(provider.id, response);
			if (context.signal.aborted) return;
			const entry: ModelsStoreEntry = { ...catalog, checkedAt };
			const published = remoteModels(entry, localGeneratedAt);
			await context.publish({ persist: entry, update: () => publish(mergeModels(baseline, published)) });
		},
	};
}

function migrateOpenRouterChatImageApi(models: readonly AnyModel[]): readonly AnyModel[] {
	if (!models.some((model) => model.api === "openrouter-images")) return models;
	if (models.some((model) => model.api === "openrouter-chat-images")) return models;
	return models.map((model) =>
		model.api === "openrouter-images" ? { ...model, api: "openrouter-chat-images" } : model,
	);
}

export function withPersonalizedCatalog(
	provider: Provider,
	personalize: PersonalizeCatalog,
	localGeneratedAt: number | undefined,
): Provider {
	const { baseline, publish, getModels, getAllModels } = modelCatalog(provider);
	return {
		...provider, getModels, getAllModels,
		refreshModels: async (context) => {
			const restored = migrateOpenRouterChatImageApi(
				(context.stored?.models ?? []).filter((model) => model.provider === provider.id),
			);
			if (!await context.publish({ update: () => publish(restored) })) return;
			if (!context.allowNetwork || context.signal.aborted) return;
			if (!context.force && context.stored?.checkedAt !== undefined && Date.now() - context.stored.checkedAt < REMOTE_CATALOG_REFRESH_INTERVAL_MS) return;

			const response = await requestCatalog(provider.id, context.signal);
			if (context.signal.aborted) return;
			let remote: readonly AnyModel[] = [];
			if (response.status !== 404 && response.status !== 501) {
				if (!response.ok) throw new Error(`Model catalog request failed for ${provider.id}: ${response.status}`);
				const catalog = await readCatalog(provider.id, response);
				if (isNewer(catalog.lastModified, localGeneratedAt)) remote = migrateOpenRouterChatImageApi(catalog.models);
			}
			const personalized = await personalize(mergeModels(baseline, remote), context);
			if (context.signal.aborted) return;
			await context.publish({
				persist: { models: personalized, checkedAt: Date.now() },
				update: () => publish(personalized),
			});
		},
	};
}
