import type { CallHierarchyItem, Position } from "vscode-languageserver-protocol";
import { prepareCalls, requestDefinition, requestIncomingCalls, requestOutgoingCalls, requestReferences, type LspFeatureSession } from "../protocol/features.ts";
import { pathToFileUri } from "../protocol/uri.ts";
import type { LspClientDocumentContext, LspDocumentSymbols, LspRequestResult } from "../types.ts";

export function lspDocument(filePath: string, text: string, languageId: string): LspClientDocumentContext {
	return { uri: pathToFileUri(filePath), text, languageId };
}

/** 查询绑定同一连接与文档队列，只在 withDocument 回调期间使用。 */
export class LspDocumentSession {
	constructor(
		readonly uri: string,
		private readonly connection: LspFeatureSession,
		private readonly signal: AbortSignal,
		readonly symbols: () => Promise<LspRequestResult<LspDocumentSymbols>>,
	) {}

	prepareCalls(position: Position) {
		return prepareCalls(this.connection, this.uri, position, this.signal);
	}

	incomingCalls(item: CallHierarchyItem) {
		return requestIncomingCalls(this.connection, item, this.signal);
	}

	outgoingCalls(item: CallHierarchyItem) {
		return requestOutgoingCalls(this.connection, item, this.signal);
	}

	definition(position: Position) {
		return requestDefinition(this.connection, this.uri, position, this.signal);
	}

	references(position: Position) {
		return requestReferences(this.connection, this.uri, position, this.signal);
	}
}
