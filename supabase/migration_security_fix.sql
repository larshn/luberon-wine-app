-- Migration: Fix SECURITY DEFINER warning on user_cellar_summary view
-- Date: 2024-12-25
-- Description: Changes view from SECURITY DEFINER to SECURITY INVOKER
--              to properly respect RLS policies from cellar_wines table

-- Drop and recreate the view with security_invoker option
DROP VIEW IF EXISTS user_cellar_summary;

CREATE VIEW user_cellar_summary
WITH (security_invoker = true) AS
SELECT
  user_id,
  COUNT(DISTINCT wine_id) as unique_wines,
  SUM(quantity) as total_bottles,
  MIN(created_at) as first_added,
  MAX(updated_at) as last_updated
FROM cellar_wines
GROUP BY user_id;

-- Grant permissions on the view
GRANT SELECT ON user_cellar_summary TO authenticated;

-- Verification query (optional - run this to verify the fix worked)
-- SELECT viewname, viewowner, definition
-- FROM pg_views
-- WHERE viewname = 'user_cellar_summary';
