/** 使用调用方的规范逻辑路径，保留挂载地址中的双斜杠。 */
export function createSymbolId(input: { path: string; kind: string; symbolName: string; startByte: number }): string {
	return ["symbol", `file:${input.path}`, input.kind, input.symbolName, String(input.startByte)]
		.map((part) => encodeURIComponent(part))
		.join(":");
}
