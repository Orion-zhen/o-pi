import { childRole, runChildProcess } from "./child-entry.ts";

const role = childRole();
if (role) await runChildProcess(role);
