-- Test fixture only. Exact SQL from attendance-kiosk/2026-12-14 revision 586df59, prisma/migrations/20261215000000_attendance_kiosk/migration.sql. Not a production migration.
-- Attendance-only data. No changes to existing records or compensation.
CREATE TABLE ww_attendance_members (
  user_id text PRIMARY KEY REFERENCES "User"(id),
  jibble_person_id uuid NOT NULL UNIQUE,
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE ww_attendance_sessions (
  token_hash text PRIMARY KEY, user_id text NOT NULL REFERENCES ww_attendance_members(user_id),
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ww_attendance_login_attempts (
  subject_hash text NOT NULL, ip_hash text NOT NULL, succeeded boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ww_attendance_subject ON ww_attendance_login_attempts(subject_hash,created_at);
CREATE INDEX ww_attendance_ip ON ww_attendance_login_attempts(ip_hash,created_at);
CREATE TABLE ww_attendance_corrections (
 id uuid PRIMARY KEY, user_id text NOT NULL REFERENCES ww_attendance_members(user_id),
 work_date date NOT NULL, description text NOT NULL CHECK(length(description) BETWEEN 1 AND 1200),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','recorded_in_jibble','needs_clarification','declined')),
 created_at timestamptz NOT NULL DEFAULT now(),
 reviewed_at timestamptz, reviewer_id text REFERENCES "User"(id), review_note text
);
CREATE INDEX ww_attendance_employee_requests ON ww_attendance_corrections(user_id,created_at DESC);
CREATE INDEX ww_attendance_review_queue ON ww_attendance_corrections(status,created_at);
