-- ==========================================================
-- Organization logos (uploaded by the Governor, approved by the Adviser)
--
-- * Public storage bucket `org-logos`. The Governor uploads to
--   org-logos/<department>/<file>; only their own department's folder.
-- * public.organization_logos: one row per department. The approved
--   logo stays in use while a newer upload waits for the Adviser.
-- * submit_org_logo(path): Governor sends the uploaded file for review;
--   the department's CSC Adviser gets a notification.
-- * review_org_logo(dept, decision, remarks): CSC Adviser (own
--   department) or Admin / Super Admin approves or rejects it; the
--   department's Governor gets a notification.
--
-- Run once in Supabase Dashboard > SQL Editor. Safe to re-run.
-- ==========================================================

INSERT INTO storage.buckets (id, name, public)
VALUES ('org-logos', 'org-logos', true)
ON CONFLICT (id) DO UPDATE SET public = true;

DROP POLICY IF EXISTS "ncf org logo upload by governor" ON storage.objects;
CREATE POLICY "ncf org logo upload by governor"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'org-logos'
    AND EXISTS (
      SELECT 1 FROM public.profiles pr
      WHERE pr.id = auth.uid()
        AND pr.role = 'officer_governor'
        AND pr.department = (storage.foldername(name))[1]
    )
  );

CREATE TABLE IF NOT EXISTS public.organization_logos (
  department_code TEXT PRIMARY KEY REFERENCES public.departments(code),
  approved_path   TEXT,
  approved_at     TIMESTAMPTZ,
  pending_path    TEXT,
  status          TEXT NOT NULL DEFAULT 'None' CHECK (status IN ('None', 'Pending', 'Approved', 'Rejected')),
  submitted_by    UUID REFERENCES public.profiles(id),
  submitted_at    TIMESTAMPTZ,
  reviewed_by     UUID REFERENCES public.profiles(id),
  reviewed_at     TIMESTAMPTZ,
  remarks         TEXT
);

ALTER TABLE public.organization_logos ENABLE ROW LEVEL SECURITY;

-- Every signed-in user may read it (the header shows the approved logo).
DROP POLICY IF EXISTS "ncf org logos readable" ON public.organization_logos;
CREATE POLICY "ncf org logos readable"
  ON public.organization_logos FOR SELECT TO authenticated
  USING (true);
-- No INSERT/UPDATE/DELETE policies: changes go through the functions below.

CREATE OR REPLACE FUNCTION public.submit_org_logo(p_path TEXT)
RETURNS public.organization_logos
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_dept TEXT;
  v_name TEXT;
  v_row  public.organization_logos;
BEGIN
  SELECT role, department, full_name INTO v_role, v_dept, v_name
  FROM public.profiles WHERE id = auth.uid();

  IF v_role IS DISTINCT FROM 'officer_governor' OR v_dept IS NULL THEN
    RAISE EXCEPTION 'Only the department Governor can submit the organization logo.' USING ERRCODE = '42501';
  END IF;
  IF p_path IS NULL OR split_part(p_path, '/', 1) <> v_dept THEN
    RAISE EXCEPTION 'The logo must be uploaded to your own department folder.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.organization_logos (department_code, pending_path, status, submitted_by, submitted_at, reviewed_by, reviewed_at, remarks)
  VALUES (v_dept, p_path, 'Pending', auth.uid(), now(), NULL, NULL, NULL)
  ON CONFLICT (department_code) DO UPDATE
    SET pending_path = EXCLUDED.pending_path,
        status       = 'Pending',
        submitted_by = EXCLUDED.submitted_by,
        submitted_at = EXCLUDED.submitted_at,
        reviewed_by  = NULL,
        reviewed_at  = NULL,
        remarks      = NULL
  RETURNING * INTO v_row;

  PERFORM public.ncf_notify_roles(
    v_dept, ARRAY['csc_adviser'],
    'Organization logo for approval',
    coalesce(v_name, 'The Governor') || ' uploaded a new organization logo for ' || v_dept || '. Review it on your Home page.',
    'home', auth.uid()
  );
  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_org_logo(p_department TEXT, p_decision TEXT, p_remarks TEXT DEFAULT NULL)
RETURNS public.organization_logos
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_dept TEXT;
  v_row  public.organization_logos;
BEGIN
  IF p_decision NOT IN ('Approved', 'Rejected') THEN
    RAISE EXCEPTION 'Decision must be Approved or Rejected.' USING ERRCODE = '22023';
  END IF;

  SELECT role, department INTO v_role, v_dept FROM public.profiles WHERE id = auth.uid();
  IF v_role IS NULL OR v_role NOT IN ('csc_adviser', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Only the CSC Adviser can review the organization logo.' USING ERRCODE = '42501';
  END IF;
  IF v_role = 'csc_adviser' AND v_dept IS DISTINCT FROM p_department THEN
    RAISE EXCEPTION 'You can only review your own department''s logo.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.organization_logos WHERE department_code = p_department FOR UPDATE;
  IF v_row.department_code IS NULL OR v_row.status <> 'Pending' OR v_row.pending_path IS NULL THEN
    RAISE EXCEPTION 'There is no logo waiting for review.' USING ERRCODE = '22023';
  END IF;

  IF p_decision = 'Approved' THEN
    UPDATE public.organization_logos
    SET approved_path = pending_path, approved_at = now(), pending_path = NULL,
        status = 'Approved', reviewed_by = auth.uid(), reviewed_at = now(),
        remarks = NULLIF(trim(coalesce(p_remarks, '')), '')
    WHERE department_code = p_department
    RETURNING * INTO v_row;
  ELSE
    UPDATE public.organization_logos
    SET status = 'Rejected', reviewed_by = auth.uid(), reviewed_at = now(),
        remarks = NULLIF(trim(coalesce(p_remarks, '')), '')
    WHERE department_code = p_department
    RETURNING * INTO v_row;
  END IF;

  PERFORM public.ncf_notify_roles(
    p_department, ARRAY['officer_governor'],
    'Organization logo ' || lower(p_decision),
    CASE WHEN p_decision = 'Approved'
      THEN 'Your organization logo was approved and now shows on the dashboard.'
      ELSE 'Your organization logo was rejected' || coalesce(': ' || NULLIF(trim(coalesce(p_remarks, '')), ''), '.') END,
    'home', auth.uid()
  );
  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_org_logo(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_org_logo(TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.review_org_logo(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_org_logo(TEXT, TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
