-- server/db/init.sql
-- 只做两件事：装扩展。表结构交给 migrate.ts，便于版本管理

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;