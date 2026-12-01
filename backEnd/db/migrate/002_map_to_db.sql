-- 002_map_to_db.sql —— 把业务里原有的内存 Map 对齐到数据库

CREATE EXTENSION IF NOT EXISTS vector;

-- Prompt：原 Map 有 description / builtin 两个字段
ALTER TABLE prompt_templates ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
ALTER TABLE prompt_templates ADD COLUMN IF NOT EXISTS builtin      BOOLEAN NOT NULL DEFAULT false;

-- 文档：原 Map 用 source / chunkSize / updatedAt
ALTER TABLE documents ADD COLUMN IF NOT EXISTS source     TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS chunk_size INT  NOT NULL DEFAULT 500;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- 向量模型可能不是 1024 维，去掉固定维度限制
ALTER TABLE document_chunks ALTER COLUMN embedding TYPE vector;

-- ERP 审批任务：原 Map<taskId, task>
CREATE TABLE IF NOT EXISTS approval_tasks (
  id         TEXT PRIMARY KEY,
  task       JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);