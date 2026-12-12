import type { DialogUI } from "../../render.ts";
import type { WorkspaceModels } from "../../../harness/model-services/workspace-models.ts";
import { formatBytes, LlamaClient, type LlamaModelInfo, normalizeLlamaServerUrl } from "../../../harness/model-services/llama/client.ts";
import { findHuggingFaceToken, HuggingFaceClient } from "../../../harness/model-services/llama/huggingface.ts";
import { llamaModelIsLoaded } from "../../../harness/model-services/llama/model-kind.ts";
import { LLAMA_PROVIDER_ID } from "../../../harness/model-services/llama/provider.ts";
import { type LlamaUi, runWithProgress, showLlamaUi } from "./ui.ts";

function isConnectionError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	const message = `${error.name} ${error.message}`.toLowerCase();
	return message.includes("fetch failed") || message.includes("timeout") || message.includes("network");
}

function connectionErrorMessage(error: unknown): string {
	if (isConnectionError(error)) return "Could not connect to the server.";
	return error instanceof Error ? error.message : String(error);
}

function parseHuggingFaceModel(value: string): { repository: string; quantization?: string } {
	const colon = value.indexOf(":", value.indexOf("/") + 1);
	return colon < 0
		? { repository: value }
		: { repository: value.slice(0, colon), quantization: value.slice(colon + 1) };
}

export async function manageLlama(models: WorkspaceModels, dialog: DialogUI, lifetime: AbortSignal) {
	const result = await models.getAuth(LLAMA_PROVIDER_ID, { signal: lifetime });
	if (!result) {
		dialog.notify(`Configure llama.cpp with /login ${LLAMA_PROVIDER_ID}`, "warning");
		return undefined;
	}
	const configuredUrl = result.env?.LLAMA_BASE_URL;
	const serverUrl = normalizeLlamaServerUrl(
		typeof configuredUrl === "string" && configuredUrl ? configuredUrl : (result.auth.baseUrl ?? ""),
	);
	const client = new LlamaClient(serverUrl, result.auth.apiKey);
	const syncCatalog = async (catalog?: LlamaModelInfo[]): Promise<LlamaModelInfo[]> => {
		const signal = AbortSignal.any([lifetime, AbortSignal.timeout(15_000)]);
		const current = catalog ?? (await client.list({ signal }));
		const result = await models.refresh({
			providers: [LLAMA_PROVIDER_ID],

			allowNetwork: true,
			signal,
		});
		if (result.aborted) throw new Error("Model catalog refresh timed out.");
		const refreshError = result.errors.get(LLAMA_PROVIDER_ID);
		if (refreshError) throw refreshError;
		return current;
	};

	const loadModel = async (
		ui: LlamaUi,
		catalog: LlamaModelInfo[],
		target: LlamaModelInfo,
	): Promise<void> => {
		const loaded = catalog.filter((model) => model.id !== target.id && llamaModelIsLoaded(model));
		let replace = false;
		if (loaded.length > 0) {
			const choice = await ui.select(`${loaded.length} model${loaded.length === 1 ? " is" : "s are"} loaded`, [
				"Unload all and load",
				"Keep loaded and load",
				"Cancel",
			]);
			if (!choice || choice === "Cancel") return;
			replace = choice === "Unload all and load";
		}

		const restoreLoaded = async (): Promise<void> => {
			dialog.notify("Restoring previously loaded models");
			for (const model of loaded) await client.loadAndWait(model.id, () => {}, lifetime);
			await syncCatalog();
		};
		if (replace) {
			for (const model of loaded) await client.unloadAndWait(model.id, lifetime);
		}

		try {
			const result = await runWithProgress(ui, {
				title: "Loading model",
				model: target.id,
				initialMessage: "Starting…",
				cancelTitle: "Stop loading?",
				cancelMessage: target.id,
				run: (signal, update) => client.loadAndWait(target.id, update, AbortSignal.any([signal, lifetime])),
				cancel: () => client.unload(target.id),
			});
			if (result.cancelled) {
				if (replace) await restoreLoaded();
				return;
			}
			const refreshed = await syncCatalog();
			const loadedModel = refreshed.find((model) => model.id === target.id);
			dialog.notify(
				loadedModel?.status.value === "loaded" ? `Loaded ${target.id}` : `Load started for ${target.id}`,
			);
		} catch (error) {
			if (replace) {
				try {
					await restoreLoaded();
				} catch {

				}
			}
			throw error;
		}
	};

	const unloadModel = async (
		ui: LlamaUi,
		model: LlamaModelInfo,
	): Promise<void> => {
		if (!(await ui.confirm("Unload model?", model.id))) return;
		await client.unloadAndWait(model.id, lifetime);
		await syncCatalog();
		dialog.notify(`Unloaded ${model.id}`);
	};

	const downloadModel = async (ui: LlamaUi): Promise<void> => {
		const huggingFace = new HuggingFaceClient(await findHuggingFaceToken());
		const selected = await ui.searchModels((query, signal) => huggingFace.search(query, AbortSignal.any([signal, lifetime])));
		if (!selected) return;
		const parsed = parseHuggingFaceModel(selected);
		ui.showStatus("Loading model details", parsed.repository);
		const details = await huggingFace.details(parsed.repository, lifetime);
		if (details.gated) {
			const approval = details.gated === "manual" ? "Manual approval is required" : "Accept the access terms";
			const choice = await ui.select(
				`Hugging Face access required\n${details.id}\n\n${approval} at:\nhttps://huggingface.co/${details.id}\n\nThe llama.cpp server needs HF_TOKEN with access.`,
				["Continue", "Back"],
			);
			if (choice !== "Continue") return;
		}
		let quantization = parsed.quantization;
		if (!quantization && details.quantizations.length > 0) {
			const options = details.quantizations.map((entry) => {
				const detail = [
					entry.size === undefined ? undefined : formatBytes(entry.size),
					entry.name === "Q4_K_M" ? "recommended" : undefined,
				]
					.filter((value): value is string => Boolean(value))
					.join(" · ");
				return detail ? `${entry.name} · ${detail}` : entry.name;
			});
			const choice = await ui.select(`Select quantization\n${details.id}`, options);
			if (!choice) return;
			quantization = details.quantizations[options.indexOf(choice)]?.name;
			if (!quantization) return;
		}
		const model = quantization ? `${details.id}:${quantization}` : details.id;
		const result = await runWithProgress(ui, {
			title: "Downloading model",
			model,
			initialMessage: "Starting…",
			cancelTitle: "Stop download?",
			cancelMessage: model,
			run: (signal, update) => client.downloadAndWait(model, update, AbortSignal.any([signal, lifetime])),
			cancel: () => client.unload(model),
		});
		if (result.cancelled) return;
		await syncCatalog(result.value);
		dialog.notify(`Downloaded ${model}`);
	};

	await showLlamaUi(dialog, async (ui) => {
		const readCatalog = async (): Promise<LlamaModelInfo[] | undefined> => {
			while (true) {
				try {
					return await syncCatalog();
				} catch (error) {
					if (lifetime.aborted || (await ui.connectionError(client.serverUrl, connectionErrorMessage(error))) === "close") {
						return undefined;
					}
				}
			}
		};

		let catalog = await readCatalog();
		if (!catalog) return;
		while (true) {
			const action = await ui.showModels(client.serverUrl, catalog);
			if (action.type === "close") return;
			let actionError: unknown;
			try {
				if (action.type === "download") await downloadModel(ui);
				else if (llamaModelIsLoaded(action.model)) await unloadModel(ui, action.model);
				else if (action.model.status.value === "unloaded")
					await loadModel(ui, catalog, action.model);
				else dialog.notify(`${action.model.id} is ${action.model.status.value}`, "warning");
			} catch (error) {
				actionError = error;
			}
			const refreshed = await readCatalog();
			if (!refreshed) return;
			catalog = refreshed;
			if (actionError && !isConnectionError(actionError)) {
				dialog.notify(actionError instanceof Error ? actionError.message : String(actionError), "error");
			}
		}
	});
}
