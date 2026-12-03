-- 002_vector_index.sql
-- HNSW 近似最近邻索引：余弦距离
-- embedding 列是无维度限制的 vector（见 002_map_to_db），HNSW 必须知道维度，
-- 所以用表达式索引按 config.rag.embedDim 固定为 1024 维；换 embedding 模型时同步改这里
CREATE INDEX IF NOT EXISTS idx_chunks_embedding
ON document_chunks
USING hnsw ((embedding::vector(1024)) vector_cosine_ops)
WITH (m = 16, ef_construction = 64);