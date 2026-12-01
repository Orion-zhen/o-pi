import { sshAddress } from "./ssh/address.ts";

export const connections = {
	[sshAddress.name]: sshAddress,
};

export type RemoteProtocol = keyof typeof connections;
export const remoteProtocols = Object.values(connections);
