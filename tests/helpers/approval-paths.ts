import { workspaceApprovalPaths } from "../../src/harness/approval/request/path.ts";
import { hostSite } from "../../src/harness/workspace/site.ts";

export const localApprovalPaths = workspaceApprovalPaths(hostSite);
