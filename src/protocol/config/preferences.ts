export const materialRegions = ["canvas", "sidebar", "toolbar", "inspector", "composer", "floating", "dialog", "overlay"] as const;
export type MaterialRegion = typeof materialRegions[number];
export interface MaterialSurface { opacity: number; dark_opacity: number; blur: number; saturation: number }
export type GuiMaterials = { enabled: boolean; desktop: boolean } & Record<MaterialRegion, MaterialSurface>;

export interface GuiAppearance {
	theme: "system" | "light" | "dark";
	theme_color: string;
	materials: GuiMaterials;
	fonts: { ui: string[]; code: string[] };
	font_sizes: { ui: number; chat: number; code: number };
}

export interface GuiPreferences extends GuiAppearance {
	send_shortcut: "mod-enter" | "enter";
	open_file_links_externally: boolean;
	prevent_sleep_while_running: boolean;
	session_cache: { idle_limit: number; idle_seconds: number };
	desktop_web: { enabled: boolean; host: string; port: number };
}

export type GuiConfigDocument = {
	path: string;
	defaults: GuiPreferences;
} & ({ state: "ready"; content: string | null; value: GuiPreferences } | { state: "error"; content: string; message: string });

export type GuiConfigDraft = GuiConfigDocument & { content: string };
