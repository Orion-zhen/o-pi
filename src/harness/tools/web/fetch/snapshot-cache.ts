import type { WebFetchPage, WebFetchPdf } from "../content/types.ts";
import type { WebFetchMode } from "../core/types.ts";
import type { PrivateNetworkGrant } from "../network/private-network-grant.ts";
import type { ValidatedUrl } from "../network/types.ts";

const DEFAULT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 32;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;

export interface SnapshotKey {
	url: string;
	page: string;
	pdf: string;
}

export function snapshotKeyFor(requested: ValidatedUrl, mode: Exclude<WebFetchMode, "image">, mediaEnabled: boolean, grant: PrivateNetworkGrant | undefined): SnapshotKey {
	const access = grant ? `${grant.scope}:${grant.origin}` : "public";
	const url = `${access}\0${requested.url}`;
	return {
		url,
		page: `${url}\0${mode}:${mediaEnabled}:${mode === "source" ? "" : requested.fragment}`,
		pdf: `${url}\0pdf:${requested.fragment}`,
	};
}

interface Snapshot {
	url: string;
	resource: Omit<WebFetchPage, "directMedia"> | WebFetchPdf;
	createdAt: number;
	sizeBytes: number;
}

export class SnapshotCache {
	private readonly entries = new Map<string, Snapshot>();
	private totalBytes = 0;

	get(key: SnapshotKey): WebFetchPage | WebFetchPdf | undefined {
		const now = Date.now();
		for (const [id, entry] of this.entries) {
			if (now - entry.createdAt > DEFAULT_TTL_MS) this.remove(id, entry);
		}
		const id = this.entries.has(key.page) ? key.page : key.pdf;
		const entry = this.entries.get(id);
		if (entry === undefined) return undefined;
		this.entries.delete(id);
		this.entries.set(id, entry);
		return entry.resource;
	}

	set(key: SnapshotKey, value: WebFetchPage): boolean {
		const { directMedia: _media, ...page } = value;
		return this.store(key, page, Buffer.byteLength(page.text, "utf8") + Buffer.byteLength(JSON.stringify(page.analysis), "utf8"));
	}

	setPdf(key: SnapshotKey, value: WebFetchPdf, previous: WebFetchPdf | undefined): boolean {
		const current = previous && this.entries.get(key.pdf);
		if (previous && current?.resource !== previous) return false;
		let size = value.bytes.byteLength;
		for (const text of value.textPages.values()) size += Buffer.byteLength(text, "utf8");
		return this.store(key, value, size, current?.createdAt);
	}

	clear(): void {
		this.entries.clear();
		this.totalBytes = 0;
	}

	private store(key: SnapshotKey, resource: Snapshot["resource"], sizeBytes: number, createdAt = Date.now()): boolean {
		const pdf = "bytes" in resource;
		const id = pdf ? key.pdf : key.page;
		for (const [otherId, entry] of this.entries) {
			if (entry.url !== key.url) continue;
			if (otherId === id || ("bytes" in entry.resource) !== pdf) this.remove(otherId, entry);
		}
		if (sizeBytes > DEFAULT_MAX_BYTES || !pdf && resource.format === "image") return false;
		this.entries.set(id, { url: key.url, resource, createdAt, sizeBytes });
		this.totalBytes += sizeBytes;
		for (const [oldestKey, entry] of this.entries) {
			if (this.entries.size <= DEFAULT_MAX_ENTRIES && this.totalBytes <= DEFAULT_MAX_BYTES) break;
			this.remove(oldestKey, entry);
		}
		return true;
	}

	private remove(key: string, entry: Snapshot): void {
		this.entries.delete(key);
		this.totalBytes -= entry.sizeBytes;
	}
}
