-- FutureChange Stage H: organization-owned recruitment workspace records.
CREATE TABLE organization_job_requisitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_by_user_id uuid NOT NULL REFERENCES app_users(id),
  title text NOT NULL CHECK (length(title) BETWEEN 2 AND 240),
  department text,
  location text,
  work_mode text NOT NULL CHECK (work_mode IN ('remote','hybrid','on_site')),
  employment_type text NOT NULL CHECK (length(employment_type) BETWEEN 1 AND 80),
  description text NOT NULL CHECK (length(description) BETWEEN 20 AND 12000),
  salary_min numeric(14,2),
  salary_max numeric(14,2),
  salary_currency char(3),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','paused','closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id,workspace_id),
  CHECK (salary_min IS NULL OR salary_min >= 0),
  CHECK (salary_max IS NULL OR salary_max >= 0),
  CHECK (salary_min IS NULL OR salary_max IS NULL OR salary_max >= salary_min),
  CHECK ((salary_min IS NULL AND salary_max IS NULL AND salary_currency IS NULL) OR salary_currency ~ '^[A-Z]{3}$')
);
CREATE INDEX idx_org_requisitions_workspace ON organization_job_requisitions(workspace_id,status,updated_at DESC);
CREATE TABLE agency_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_by_user_id uuid NOT NULL REFERENCES app_users(id),
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 160),
  email text,
  phone text,
  location text,
  source text NOT NULL DEFAULT 'agency_added' CHECK (length(source) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id,workspace_id),
  CHECK (email IS NULL OR (length(email) <= 254 AND email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')),
  CHECK (phone IS NULL OR length(phone) <= 40)
);
CREATE UNIQUE INDEX idx_agency_candidate_email_unique ON agency_candidates(workspace_id,lower(email)) WHERE email IS NOT NULL;
CREATE INDEX idx_agency_candidates_workspace ON agency_candidates(workspace_id,created_at DESC);
CREATE TABLE agency_candidate_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  requisition_id uuid NOT NULL,
  candidate_id uuid NOT NULL,
  assigned_to_user_id uuid REFERENCES app_users(id),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','screening','shortlisted','interview','offer','hired','rejected','withdrawn')),
  created_by_user_id uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (requisition_id,workspace_id) REFERENCES organization_job_requisitions(id,workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (candidate_id,workspace_id) REFERENCES agency_candidates(id,workspace_id) ON DELETE CASCADE,
  UNIQUE (requisition_id,candidate_id),
  UNIQUE (id,workspace_id)
);
CREATE INDEX idx_agency_applications_workspace_status ON agency_candidate_applications(workspace_id,status,updated_at DESC);
CREATE TABLE agency_application_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  application_id uuid NOT NULL,
  author_user_id uuid NOT NULL REFERENCES app_users(id),
  note text NOT NULL CHECK (length(note) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (application_id,workspace_id) REFERENCES agency_candidate_applications(id,workspace_id) ON DELETE CASCADE
);
CREATE INDEX idx_agency_application_notes_time ON agency_application_notes(workspace_id,application_id,created_at DESC);
COMMENT ON TABLE organization_job_requisitions IS 'Agency/business-owned job requisitions and vacancy details.';
COMMENT ON TABLE agency_candidates IS 'Agency-owned recruitment records. These are separate from applicant-owned personal career profiles.';
COMMENT ON TABLE agency_candidate_applications IS 'Organization-owned candidate pipeline records, scoped to one workspace.';
COMMENT ON TABLE agency_application_notes IS 'Organization-owned recruiter notes; never written into an individual applicant personal profile.';

CREATE TABLE agency_candidate_applicant_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  candidate_id uuid NOT NULL,
  applicant_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  data_access_grant_id uuid NOT NULL REFERENCES data_access_grants(id) ON DELETE RESTRICT,
  linked_by_user_id uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (candidate_id,workspace_id) REFERENCES agency_candidates(id,workspace_id) ON DELETE CASCADE,
  UNIQUE (candidate_id,applicant_user_id)
);
CREATE INDEX idx_agency_candidate_applicant_link ON agency_candidate_applicant_links(workspace_id,applicant_user_id);
COMMENT ON TABLE agency_candidate_applicant_links IS 'Links agency-owned candidate records to an individual applicant only while backed by an explicit, revocable data access grant.';
