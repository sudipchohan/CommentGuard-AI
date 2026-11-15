-- Fix infinite RLS recursion between workspaces and workspace_members SELECT policies.
-- wm_select_member previously subqueried workspaces, which itself subqueried workspace_members,
-- creating an infinite cycle (42P17). Simplify to own-row-only access.
DROP POLICY IF EXISTS "wm_select_member" ON workspace_members;
CREATE POLICY "wm_select_member" ON workspace_members
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());
