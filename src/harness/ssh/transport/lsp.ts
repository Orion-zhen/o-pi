import { PassThrough, Writable } from "node:stream";
import type { LspTransportConnection } from "../../lsp/protocol/transport.ts";

export function lspStream(start: (data: (bytes: Buffer) => void) => Promise<unknown>, feed: (bytes: string | null) => Promise<unknown>, stop: () => void): LspTransportConnection {
	const reader = new PassThrough();
	const failed = Promise.withResolvers<never>();
	void failed.promise.catch(() => {});
	let closing = false, ended = false;
	const writer = new Writable({
		write(bytes: Buffer, _encoding, done) {
			async function send() {
				for (let i = 0; i < bytes.length; i += 32768) await feed(bytes.subarray(i, i + 32768).toString("base64"));
			}
			void send().then(() => done(), done);
		},
		final(done) { void feed(null).then(() => done(), done); },
	});
	writer.on("error", err => { if (!closing) failed.reject(err); });
	const closed = start(b => { reader.write(b); }).then(() => {
		if (!closing) failed.reject(new Error("Language server closed"));
	}, e => { if (!closing) failed.reject(e); }).finally(() => { ended = true; reader.end(); });
	return { reader, writer, closed, failure: failed.promise, stderrTail: () => undefined,
		beginClose() { closing = true; }, async close() {
			closing = true;
			if (!ended) stop();
			await closed;
			writer.destroy(); reader.destroy();
		},
	};
}
