import { createRoot } from "react-dom/client";
import { trackInputMode } from "@/ui/platform/input-mode.ts";
import { trackViewport } from "@/app/layout/viewport.ts";
import { installGlobalDiagnostics, reportDiagnostic } from "@/diagnostics/diagnostics.ts";
import "@/diagnostics/diagnostics.css";
import { FocusMotion } from "@/ui/motion/focus-motion.tsx";
import { applyMotionTokens } from "@/ui/motion/transitions.ts";
import { applyThemeColor } from "@/ui/theme/apply.ts";
import { DEFAULT_THEME_COLOR } from "@/ui/theme/palette.ts";
import "./chat-styles.ts";
import "@/features/chat/composer/composer.css";

applyMotionTokens();
installGlobalDiagnostics();
document.title = window.opi ? "opi-desktop" : "opi-web";
void import("@/app/app.tsx").then(({ App }) => {
	applyThemeColor(DEFAULT_THEME_COLOR);
	const root = document.getElementById("root");
	if (!root) throw new Error("Missing application root");
	trackInputMode();
	trackViewport(root);
	createRoot(root, {
		onUncaughtError: (error, info) => { reportDiagnostic("react-root", "application", error, info.componentStack); },
	}).render(<><App /><FocusMotion /></>);
}).catch((error: unknown) => { reportDiagnostic("startup", "application", error); });
