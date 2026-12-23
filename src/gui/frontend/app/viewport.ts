export function trackViewport(root: HTMLElement) {
	const viewport = window.visualViewport;
	if (!viewport) return;
	const update = () => {
		// 仅适配软键盘和浏览器工具栏，双指缩放交给浏览器。
		if (viewport.scale !== 1) return;
		root.style.setProperty("--visible-height", `${viewport.height}px`);
		root.style.setProperty("--visible-top", `${viewport.offsetTop}px`);
	};
	update();
	viewport.addEventListener("resize", update);
	viewport.addEventListener("scroll", update);
}
