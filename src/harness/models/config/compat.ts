import type { ProviderCompat, SystemOneCompat } from "@earendil-works/pi-ai/providers/compat-schema";

export const MERGED_COMPAT_FIELDS = ["openRouterRouting", "vercelGatewayRouting", "chatTemplateKwargs", "chatTemplateArgs"] as const;

/** 只有这些嵌套字段按键继承，其余值整体替换。 */
export function mergeCompat(base: ProviderCompat, override?: ProviderCompat): ProviderCompat;
export function mergeCompat(base?: ProviderCompat, override?: ProviderCompat): ProviderCompat | undefined;
export function mergeCompat(base?: ProviderCompat, override?: ProviderCompat) {
	if (!override) return base;
	if (!base) return override;
	const merged = { ...base, ...override };
	for (const key of MERGED_COMPAT_FIELDS) {
		if (base[key] && override[key]) Object.assign(merged, { [key]: { ...base[key], ...override[key] } });
	}
	return merged;
}

export function classifierCompat(compat?: ProviderCompat): SystemOneCompat | undefined {
	const { imageInput, sendImageOptInHeader } = compat ?? {};
	if (imageInput === undefined && sendImageOptInHeader === undefined) return undefined;
	return {
		...(imageInput !== undefined && { imageInput }),
		...(sendImageOptInHeader !== undefined && { sendImageOptInHeader }),
	};
}
