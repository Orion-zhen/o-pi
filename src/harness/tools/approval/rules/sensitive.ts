import type { ShellApprovalRequest, ShellArg } from "../types.ts";

export const sensitiveName = /TOKEN|SECRET|PASS|CREDENTIAL|AUTH|(?:API|PRIVATE|ACCESS)_?KEY/iu;

export function sensitiveValues(environment: ShellApprovalRequest["detail"]["environment"]): string[] {
	return Object.entries(environment ?? {}).flatMap(([name, value]) => sensitiveName.test(name) && value ? [value] : []);
}

export function containsSecret(arg: ShellArg, secrets: string[]): boolean {
	if (typeof arg === "string") return secrets.some(value => arg === value || value.length >= 8 && arg.includes(value));
	return arg.sensitive === true;
}
