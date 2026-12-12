import { act } from "react";
import { expect, it, vi } from "vitest";
import { ProviderAuth } from "../../../../src/gui/frontend/features/auth/provider-auth.tsx";
import { useReactFixture } from "../../helpers/react-fixture.ts";

const render = useReactFixture();

it("认证页按服务提供登录方式，已配置的服务可重新登录或退出", async () => {
	const send = vi.fn(async () => {});
	await render(<ProviderAuth providers={[
		{ id: "openai-codex", name: "OpenAI Codex", apiKey: false, oauth: true, authenticated: true },
		{ id: "deepseek", name: "DeepSeek", apiKey: true, oauth: false, authenticated: false },
		{ id: "anthropic", name: "Anthropic", apiKey: true, oauth: true, authenticated: false },
	]} send={send} disabled={false} />);
	const rows = [...document.querySelectorAll(".list-row")];
	expect(rows.map(row => [...row.querySelectorAll("button")].map(button => button.textContent))).toEqual([
		["OAuth", "退出"], ["API Key"], ["API Key", "OAuth"],
	]);
	await act(async () => rows[1]?.querySelector("button")?.click());
	expect(send).toHaveBeenCalledWith({ action: "login", provider: "deepseek", type: "api_key" });
});
