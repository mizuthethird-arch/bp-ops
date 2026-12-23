INSERT IGNORE INTO feature_flags (venue_id, `key`, enabled, updated_by, updated_at) VALUES
  ('11111111-1111-1111-1111-111111111111', 'channels.delivery', 1, NULL, NOW(3)),
  ('11111111-1111-1111-1111-111111111111', 'channels.whatsapp', 1, NULL, NOW(3)),
  ('11111111-1111-1111-1111-111111111111', 'channels.sms', 1, NULL, NOW(3)),
  ('11111111-1111-1111-1111-111111111111', 'channels.public_api', 1, NULL, NOW(3)),
  ('11111111-1111-1111-1111-111111111111', 'venue.google_hours', 1, NULL, NOW(3)),
  ('11111111-1111-1111-1111-111111111111', 'growth.review_requests', 1, NULL, NOW(3)),
  ('11111111-1111-1111-1111-111111111111', 'content.instagram', 1, NULL, NOW(3));
