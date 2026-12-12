import type { AuthOperationOptions, Credential, CredentialStore } from "@earendil-works/pi-ai";
import { join } from "node:path";
import { getAgentDir } from "../session/paths.ts";
import { resolveConfigValueUncached } from "./resolve-value.ts";
import { LockedEntries } from "./locked-entries.ts";

const commands = new Map<string, string | undefined>();

function resolveStoredKey(key: string, env?: Record<string, string>) {
	if (!key.startsWith("!")) return resolveConfigValueUncached(key, env);
	if (!commands.has(key)) commands.set(key, resolveConfigValueUncached(key));
	return commands.get(key);
}

export class FileCredentials implements CredentialStore {
	private entries: LockedEntries<Credential>;
	constructor(path = join(getAgentDir(), "auth.json"), private temporary?: { provider: string; key: string }) { this.entries = new LockedEntries(path); }

	async read(provider: string, options?: AuthOperationOptions) {
		if (provider === this.temporary?.provider) return { type: "api_key" as const, key: this.temporary.key };
		const data = await this.entries.latest(options?.signal);
		options?.signal?.throwIfAborted();
		const entry = data[provider];
		if (entry?.type !== "api_key" || entry.key === undefined) return entry;
		const { key, ...rest } = entry;
		const resolved = resolveStoredKey(key, entry.env);
		return resolved === undefined ? rest : { ...rest, key: resolved };
	}

	async list(options?: AuthOperationOptions) {
		const data = await this.entries.latest(options?.signal);
		options?.signal?.throwIfAborted();
		return Object.entries(data).map(([providerId, entry]) => ({ providerId, type: entry.type }));
	}

	async modify(provider: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>, options?: AuthOperationOptions) {
		return this.entries.modify(provider, async current => {
			const next = await fn(current);
			if (next?.type === "api_key" && next.key) commands.delete(next.key);
			return next;
		}, options);
	}
	delete(provider: string, options?: AuthOperationOptions) { return this.entries.delete(provider, options); }
	settle() { return this.entries.settle(); }
}
