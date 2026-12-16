import { WEB_SEARCH_PROVIDER_IDS } from "../core/types.ts";

/** 各项已由 schema 或表单选项校验，合并两组后每个引擎必须恰好出现一次。 */
export function validSearchProviderGroups(groups: { primary_providers: readonly string[]; auxiliary_providers: readonly string[] }): boolean {
	const { primary_providers: primary, auxiliary_providers: auxiliary } = groups;
	const count = WEB_SEARCH_PROVIDER_IDS.length;
	return primary.length + auxiliary.length === count && new Set([...primary, ...auxiliary]).size === count;
}
