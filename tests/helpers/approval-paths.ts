import { workspaceApprovalPaths } from "../../src/harness/tools/approval/request/path.ts";
import { hostSite } from "../../src/harness/workspace/site.ts";

export const localApprovalPaths = workspaceApprovalPaths(hostSite);
