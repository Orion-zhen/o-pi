import { registeredApis } from "../../../../../../src/harness/models/catalog/apis.ts";
import { vi } from "vitest";
import { button, click, named } from "../../../forms/form-fixture.ts";
import { renderSettings, saveConfig } from "../../../forms/settings-fixture.tsx";
import { parseModelsDocument } from "../../../../../../src/harness/models/config/document.ts";
import { modelsConfigSchema, type ProviderConfig } from "../../../../../../src/harness/models/config/schema.ts";
import type { SessionProtocols } from "../../../../../../src/protocol/config/model-services.ts";
import type { CatalogQuery, ClientQueryResults, Query } from "../../../../../../src/protocol/queries.ts";
import { ModelServicesSettings } from "../../../../../../src/gui/frontend/features/models/services/model-services-settings.tsx";
import { SettingsCategoryContext } from "../../../../../../src/gui/frontend/forms/drafts.tsx";
import type { ConfigCommand } from "../../../../../../src/gui/frontend/connection/connection.ts";
import type { CatalogSession } from "../../../../../../src/gui/frontend/features/models/services/use-service-catalog.ts";

export function serviceQueries(catalog: Query<CatalogQuery>, protocols: () => Promise<SessionProtocols> = async () => ({})): CatalogSession["query"] {
	type Request = Parameters<CatalogSession["query"]>[0];
	function query<Q extends Request>(request: Q): Promise<ClientQueryResults[Q["query"]]>;
	function query(request: Request) {
		return request.query === "modelServiceProtocols" ? protocols() : catalog(request);
	}
	return query;
}

export function serviceFixture(content: string | null) {
	const globalQuery = vi.fn<Query<{ query: "modelServices" }>>().mockResolvedValue({ path: "models.json", content, schema: modelsConfigSchema, apis: registeredApis(),
		sdk: { openai: { chat: "openai-responses", apis: {} }, google: { chat: "google-generative-ai", apis: {} } },
	});
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	const render = (session: CatalogSession | null = null) => renderSettings(
		<SettingsCategoryContext value="models">
			<ModelServicesSettings globalQuery={globalQuery} send={send} disabled={false} session={session} />
		</SettingsCategoryContext>,
	);
	return { send, render };
}

export async function renderServices(content: string | null) {
	const { send, render } = serviceFixture(content);
	await render();
	return send;
}

export async function openModel(provider: ProviderConfig, id = "m", providerId = "local") {
	const send = await renderServices("// 模型配置\n" + JSON.stringify({ providers: { [providerId]: provider } }));
	await click(button(`编辑服务 ${providerId}`));
	await click(button(`编辑模型 ${id}`));
	return async () => {
		send.mockClear();
		const { content } = await saveConfig(send, "saveModelServices");
		return { content, provider: parseModelsDocument(content).providers[providerId] };
	};
}

export function model() {
	const element = document.querySelector<HTMLElement>(".service-model");
	if (!element) throw new Error("缺少模型表单");
	return element;
}
export const modelButton = (label: string) => button(label, model());
export const effortInput = (level: string) => model().querySelector<HTMLInputElement>(`input[aria-label="opi ${level} 对应的服务商值"]`);
export async function expand(...labels: string[]) {
	for (const label of labels) await click(named(label, model()));
}
