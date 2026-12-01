import {
	configLayerFingerprint, loadLocalConfigSnapshot, loadValidatedConfigLayers, resolveConfigLayerPaths,
	validateConfigLayer, type ConfigDefinition, type ConfigLayers, type ConfigProject,
} from "./loader.ts";

interface ConfigSnapshot<T> {
	fingerprint: string;
	value: T;
}

/** 同一本地快照的并发调用共用读取，每个调用方取得独立副本。 */
export class ConfigCache<T> {
	private entries = new Map<string, ConfigSnapshot<T>>();
	private pending = new Map<string, Promise<T>>();

	constructor(
		private readonly definition: ConfigDefinition,
		private readonly materialize: (layers: ConfigLayers) => T,
	) {}

	async load(project?: ConfigProject): Promise<T> {
		if (typeof project === "function") return this.materialize(await loadValidatedConfigLayers(this.definition, project));
		const { entries, pending } = this;
		const paths = resolveConfigLayerPaths(this.definition, project);
		const key = paths.map(source => source.path).join("\0");
		const fingerprint = await configLayerFingerprint(this.definition, paths);
		const cached = entries.get(key);
		if (cached?.fingerprint === fingerprint) return structuredClone(cached.value);
		const pendingKey = `${key}\0${fingerprint}`;
		let loading = pending.get(pendingKey);
		if (!loading) {
			loading = loadLocalConfigSnapshot(this.definition, paths, fingerprint).then(snapshot => {
				for (const layer of snapshot.layers) validateConfigLayer(this.definition, layer);
				const value = this.materialize(snapshot.layers);
				entries.set(key, { fingerprint: snapshot.fingerprint, value });
				return value;
			}).finally(() => pending.delete(pendingKey));
			pending.set(pendingKey, loading);
		}
		return structuredClone(await loading);
	}

	clear(): void {
		this.entries = new Map();
		this.pending = new Map();
	}
}
