import { invalidResponse, requireRecord } from "./fields.ts";
import { UsageRequestError } from "./types.ts";

const MAX_RESPONSE_BYTES = 1_048_576;
const DEFAULT_TIMEOUT_MS = 12_000;

export interface JsonRequestContext {
	headers: Record<string, string>;
	signal: AbortSignal | undefined;
}

interface JsonRequestOptions {
	body?: Record<string, string>;
	timeoutMs?: number;
}

export class UsageHttpError extends Error {
	constructor(readonly status: number) {
		super(`http_${status}`);
		this.name = "UsageHttpError";
	}
}

export async function requestJson(
	url: string,
	context: JsonRequestContext,
	options: JsonRequestOptions = {},
): Promise<Record<string, unknown>> {
	const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	const signal = context.signal === undefined
		? timeoutSignal
		: AbortSignal.any([context.signal, timeoutSignal]);
	let response: Response;
	try {
		const headers: Record<string, string> = { ...context.headers, Accept: "application/json" };
		const request: RequestInit = { headers, signal, redirect: "error" };
		if (options.body !== undefined) {
			request.method = "POST";
			request.body = JSON.stringify(options.body);
			headers["Content-Type"] = "application/json";
		}
		response = await fetch(url, request);
	} catch {
		throw requestFailure(context.signal, timeoutSignal);
	}
	if (!response.ok) {
		await response.body?.cancel().catch(() => undefined);
		throw new UsageHttpError(response.status);
	}
	let text: string;
	try {
		text = await readBody(response, MAX_RESPONSE_BYTES);
	} catch (error) {
		if (error instanceof UsageRequestError) throw error;
		throw requestFailure(context.signal, timeoutSignal);
	}
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new UsageRequestError("invalid_response");
	}
	return requireRecord(value);
}

export async function requestOptionalJson(url: string, context: JsonRequestContext): Promise<Record<string, unknown> | undefined> {
	try {
		return await requestJson(url, context, { timeoutMs: 2_500 });
	} catch (error) {
		if (error instanceof UsageHttpError || (error instanceof UsageRequestError && error.code !== "aborted")) return undefined;
		throw error;
	}
}

function requestFailure(parentSignal: AbortSignal | undefined, timeoutSignal: AbortSignal): UsageRequestError {
	if (parentSignal?.aborted) return new UsageRequestError("aborted");
	if (timeoutSignal.aborted) return new UsageRequestError("timeout");
	return new UsageRequestError("request_failed");
}

async function readBody(response: Response, maxBytes: number): Promise<string> {
	if (response.body === null) invalidResponse();
	const reader = response.body.getReader();
	const chunks: Buffer[] = [];
	let bytes = 0;
	while (true) {
		const chunk = await reader.read();
		if (chunk.done) break;
		bytes += chunk.value.byteLength;
		if (bytes > maxBytes) {
			await reader.cancel().catch(() => undefined);
			throw new UsageRequestError("response_too_large");
		}
		chunks.push(Buffer.from(chunk.value));
	}
	return Buffer.concat(chunks, bytes).toString("utf8");
}
