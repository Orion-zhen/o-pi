import { act } from "react";
import { expect, it, vi } from "vitest";
import { click, named } from "../../forms/form-fixture.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";

const render = useReactFixture();
const getDocument = vi.fn();
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));

function loadingTask() {
	const { promise, reject } = Promise.withResolvers<never>();
	return { promise, reject, onPassword: () => {}, destroy: async () => reject(new Error("加载已取消")) };
}

it("PDF 读取失败可以重试，密码保护提示不被加载取消的错误覆盖", async () => {
	document.head.innerHTML = '<base href="http://localhost/">';
	const { default: PdfPreview } = await import("../../../../../src/gui/frontend/features/workspace/preview/pdf-preview.tsx");
	const first = loadingTask(), retry = loadingTask();
	getDocument.mockReturnValueOnce(first).mockReturnValueOnce(retry);
	await render(<PdfPreview url="/document.pdf" size={512} />);
	await act(async () => first.reject(new Error("网络中断")));
	expect(document.querySelector('[role="alert"]')?.textContent).toContain("网络中断");
	await click("重试 PDF");
	await act(async () => { retry.onPassword(); });
	expect(document.querySelector('[role="alert"]')?.textContent).toContain("需要密码");
	expect(named("重试 PDF")).toBeUndefined();
});
