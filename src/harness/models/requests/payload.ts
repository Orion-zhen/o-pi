import type { Api, Model } from "@earendil-works/pi-ai";
import { isRecord } from "../../platform/record.ts";
import type { ChatOptions } from "../catalog/configured.ts";

/** 返回改写后的会话请求体。未改写时沿用 SDK 原值。 */
export function applyRequestOptions(payload: unknown, model: Pick<Model<Api>, "api">, options: ChatOptions): unknown {
	const { dropParams, extraBody } = options;
	if (!extraBody && !dropParams.length) return undefined;
	if (!isRecord(payload)) throw new Error(`API ${model.api}: extraBody/dropParams require an object payload`);
	const result = { ...payload, ...extraBody };
	for (const key of dropParams) delete result[key];
	return result;
}
