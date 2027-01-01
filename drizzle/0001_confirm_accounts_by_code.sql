-- Accounts whose own address was already confirmed with a code count as confirmed.
UPDATE "users" u SET "email_verified_at" = c."verified_at"
FROM "channels" c
WHERE c."user_id" = u."id" AND c."type" = 'email' AND c."label" = u."email" AND c."verified_at" IS NOT NULL AND u."email_verified_at" IS NULL;
