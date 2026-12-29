import { beforeEach } from "vitest";
import { useReactFixture } from "../../../helpers/react-fixture.ts";

export function useFileListFixture() {
	const render = useReactFixture();
	beforeEach(() => {
		document.body.dataset.listScroll = "";
		Object.defineProperty(document.body, "clientHeight", { value: 600 });
	});
	return render;
}
