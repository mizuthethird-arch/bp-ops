INSERT IGNORE INTO feature_flags (venue_id, `key`, enabled, updated_by, updated_at) VALUES
  ('11111111-1111-1111-1111-111111111111', 'intel.forecast', 1, NULL, NOW(3)),
  ('11111111-1111-1111-1111-111111111111', 'intel.ai_drafts', 1, NULL, NOW(3)),
  ('11111111-1111-1111-1111-111111111111', 'procurement.margins', 1, NULL, NOW(3)),
  ('11111111-1111-1111-1111-111111111111', 'procurement.purchase_orders', 1, NULL, NOW(3)),
  ('11111111-1111-1111-1111-111111111111', 'procurement.supplier_invoices', 1, NULL, NOW(3));
