import type { ModelType } from "@earendil-works/pi-ai";

export const modelTypes = ["chat", "image", "classifier"] as const;
export const overrideKeys = {
	chat: "modelOverrides", image: "imageModelOverrides", classifier: "classifierModelOverrides",
} as const satisfies Record<ModelType, string>;

export function modelKey({ type = "chat", id }: { type?: ModelType; id: string }) {
	return `${type}:${id}`;
}
