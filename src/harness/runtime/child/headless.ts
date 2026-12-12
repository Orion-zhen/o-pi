import { childRole, runChildProcess } from "./entry.ts";

const role = childRole();
if (role) await runChildProcess(role);
