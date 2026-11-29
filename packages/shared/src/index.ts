export type WorkspaceType = "personal" | "agency" | "business" | "enterprise";
export type MembershipRole = "owner" | "admin" | "member" | "viewer";

export interface HealthResponse {
  status: "ok";
  service: string;
  version: string;
}
