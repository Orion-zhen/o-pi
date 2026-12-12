import { getApiProviders } from "@earendil-works/pi-ai/compat";
import { act, type ComponentProps } from "react";
import type { SourceEditor } from "../../../../../../src/gui/frontend/forms/source-editor.tsx";
import { beforeEach, vi } from "vitest";
import { parseModelsDocument } from "../../../../../../src/harness/models/config/document.ts";
import { modelsConfigSchema, type ProviderConfig } from "../../../../../../src/harness/models/config/schema.ts";
import type { Query } from "../../../../../../src/harness/runtime/presentation/protocol/queries.ts";
import { TooltipProvider } from "../../../../../../src/gui/frontend/ui/tooltip.tsx";
import { ModelServicesSettings } from "../../../../../../src/gui/frontend/features/models/services/model-services-settings.tsx";
import { SettingsCategoryContext, SettingsStateContext, useSettingsCoordinator } from "../../../../../../src/gui/frontend/forms/drafts.tsx";
import { SettingsActions } from "../../../../../../src/gui/frontend/forms/settings-controls.tsx";
import type { ConfigCommand } from "../../../../../../src/gui/frontend/connection/connection.ts";
import { useReactFixture } from "../../../../helpers/react-fixture.ts";
import type { CatalogSession } from "../../../../../../src/gui/frontend/features/models/services/use-service-catalog.ts";

vi.mock("../../../../../../src/gui/frontend/forms/source-editor.tsx", () => ({
	SourceEditor: ({ label, value, disabled, onChange }: ComponentProps<typeof SourceEditor>) =>
		<textarea aria-label={label} value={value} disabled={disabled} onInput={(event) => onChange(event.currentTarget.value)} />,
}));

export const render = useReactFixture();
beforeEach(() => {
	vi.stubGlobal("HTMLFormElement", window.HTMLFormElement);
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
});
export const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
export const named = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent === text);
export const click = async (element: HTMLButtonElement | undefined | null) => {
	if (!element) throw new Error("缺少按钮");
	await act(async () => element.click());
};
export function View({ query, send, catalogQuery, sessionId, revision = 0, ready = !!sessionId }: {
	query: Query<{ query: "modelServices" }>; send: ConfigCommand; catalogQuery?: CatalogSession["query"]; sessionId?: string; revision?: number; ready?: boolean;
}) {
	const state = useSettingsCoordinator();
	return <TooltipProvider><SettingsStateContext value={state}><SettingsCategoryContext value="models">
		<ModelServicesSettings globalQuery={query} send={send} disabled={false}
			session={sessionId && catalogQuery ? { query: catalogQuery, snapshot: { sessionId, modelServicesRevision: revision, canSubmit: ready } } : null} />
		<SettingsActions count={state.dirtyPages.size} saving={state.saving} blocked={state.blocked} disabled={false}
			error={state.error} status={state.status} save={state.save} discard={state.discard} />
	</SettingsCategoryContext></SettingsStateContext></TooltipProvider>;
}

export const serviceQuery = (content: string) => vi.fn<Query<{ query: "modelServices" }>>().mockResolvedValue({
	path: "models.json", content, schema: modelsConfigSchema, apis: getApiProviders().map(({ api }) => api),
});

export async function openModel(provider: ProviderConfig, id = "m", providerId = "local") {
	const query = serviceQuery("// 模型配置\n" + JSON.stringify({ providers: { [providerId]: provider } }));
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await render(<View query={query} send={send} />);
	await click(button(`编辑服务 ${providerId}`));
	await click(button(`编辑模型 ${id}`));
	return async () => {
		send.mockClear();
		await click(named("保存"));
		const action = send.mock.calls[0]?.[0];
		if (action?.action !== "saveModelServices") throw new Error("未保存模型服务");
		return { content: action.content, provider: parseModelsDocument(action.content).providers[providerId] };
	};
}

export const model = () => {
	const element = document.querySelector<HTMLElement>(".service-model");
	if (!element) throw new Error("缺少模型表单");
	return element;
};
export const modelButton = (label: string) => model().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
export const expand = (label: string) => click([...model().querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent === label));
