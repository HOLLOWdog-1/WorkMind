// server/src/services/rag/bm25.ts
/**
 * BM25 关键词检索（词法召回）
 *
 * 为什么向量检索之外还要 BM25？
 *   向量召回擅长"语义相近"，但对专有名词、编号、错误码、人名这类
 *   必须精确匹配的词不敏感；BM25 按词频统计，正好互补。
 *   两路结果再用 RRF 融合（见 retrieval.ts），召回率通常比单路高。
 *
 * BM25 的核心公式（了解即可）：
 *
 *   score(q, d) = Σ IDF(qi) · f(qi,d)·(k1+1) / ( f(qi,d) + k1·(1-b+b·|d|/avgdl) )
 *
 *   - f(qi,d)：词 qi 在文档 d 中出现的次数（词频 TF）
 *   - |d| / avgdl：文档长度 / 平均文档长度，用来惩罚长文档（长文档天然更容易命中词）
 *   - k1：控制"词频饱和"速度，越大越看重重复出现（常用 1.2~2.0）
 *   - b ：控制长度归一化强度，0 不归一化，1 完全归一化（常用 0.75）
 *   - IDF：越少见的词权重越高；在全部文档中都出现的词权重接近 0
 *
 * 本文件不自己实现公式，而是用 okapibm25 库算分，
 * 我们负责：分词、从数据库装载语料、按分类过滤、把结果映射回切片。
 */
import { BM25, type BMSearcher } from 'okapibm25';
import { query } from '../../db/db.js'


/** 参与 BM25 检索的一条切片（不含向量） */
export interface Bm25Doc {
  /** document_chunks 表主键，仅用于区分 */
  id: number
  /** 所属文档 id */
  docId: string
  /** 文档标题 */
  title: string
  /** 该切片在文档内的序号（从 0 开始） */
  index: number
  /** 文档分类，用于按分类过滤 */
  category: string
  /** 切片原文，BM25 就是对它做词频统计 */
  content: string
  /** 前端展示用的摘要（前 80 字） */
  preview: string
}


/** 命中结果 = 切片信息 + BM25 分数 */
export interface Bm25Hit extends Bm25Doc {
  score: number
}

/**
 * 分词器：把一段文本拆成 BM25 可以统计的词项
 *
 * 英文/数字：按连续字母数字切，例如 "pgvector 0.8" → ["pgvector", "0"]
 * 中文：没有引入分词库（jieba 等），用 bigram（相邻两字）近似：
 *       "向量数据库" → 单字 "向","量","数","据","库" + 双字 "向量","量数","数据","据库"
 *
 * 为什么用 bigram？
 *   - 中文词与词之间没有空格，不分词的话整句会被当成一个"词"，无法匹配；
 *   - bigram 不需要词典，成本低，召回率不错；
 *   - 缺点是会产生一些无意义组合，靠 IDF 和停用词效果自然压低。
 */
export function tokenize(text: string): string[] {
    const tokens: string[] = []
    const lower = text.toLowerCase()

    // 英文单词和数字：连续的小写字母/数字算一个词
    for (const m of lower.matchAll(/[a-z0-9]+/g)) tokens.push(m[0])

    // 中文部分：先把所有非汉字字符替换成空格，再按空格分段
    const cn = lower.replace(/[^一-鿿]/g, ' ')

    for (const seg of cn.split(/\s+/)) {
        // 单字也保留：单字查询（如"假"）也能命中
        if (seg.length === 1) tokens.push(seg)

        // 相邻两字组成 bigram；长度为 1 时循环不会执行
        for (let i = 0; i < seg.length - 1; i++) tokens.push(seg.slice(i, i + 2))
    }

    return tokens
}


/**
 * 进程内的 BM25 索引
 *
 * okapibm25 在创建索引时就需要整份语料（要统计 avgdl、每个词的文档频率），
 * 所以这里把所有切片原文一次性交给它，并额外保存 docs 数组用于"下标 → 切片"的回查。
 */
export class Bm25Index {
    /** 与传给 BM25 的文档数组一一对应：第 i 条原文对应 this.docs[i] */
    private docs: Bm25Doc[] = []
    /** okapibm25 的检索器；没有文档时为 null，避免空语料报错 */
    private searcher: BMSearcher | null = null

    /** 用全量切片重建索引（不是增量添加，每次都是整体替换） */
    add(docs: Bm25Doc[]): void {
        this.docs = docs
        // 只把 content 交给库算词频；元信息留在 this.docs 里
        this.searcher = docs.length === 0 ? null : BM25(docs.map(d => d.content), { tokenizer: tokenize })
    }

    /**
     * 检索：返回按 BM25 分数降序的前 limit 条
     *
     * @param q        用户问题
     * @param limit    最多返回几条
     * @param category 可选分类过滤；命中后再过滤，可能少于 limit 条
     */
    search(q: string, limit = 20, category?: string): Bm25Hit[] {
        if (!this.searcher) return []

        // 关键词去重后再交给库；tokenizer 对 bigram 再做一次切分是幂等的
        const keywords = [...new Set(tokenize(q))]

        // k1=1.5：词频影响适中；b=0.75：较强地惩罚长文档
        return this.searcher
            .search(keywords, { k1: 1.5, b: 0.75 })
            // h.index 是命中项在原文数组里的下标，用它回查 this.docs 拿到元信息
            .filter(h => !category || this.docs[h.index]?.category === category)
            .slice(0, limit)
            .map(h => ({ ...this.docs[h.index]!, score: h.score }))
    }
}

// ── 单例索引：进程内缓存，文档变更时失效 ─────────────────────
// BM25 需要全量语料才能算 IDF，所以第一次检索时把所有切片读进内存；
// 之后复用，避免每次检索都查库 + 重建。
let index: Bm25Index | null = null

/** 懒加载：进程内没有索引时，从数据库读取全部切片并构建 */
export async function getBm25Index(): Promise<Bm25Index> {
    if (index) return index

    // 只需要原文和展示元信息，不查 embedding（BM25 不关心向量）
    const { rows } = await query<{
        id: number; doc_id: string; content: string; chunk_index: number
        title: string; category: string
    }>(`
        SELECT c.id, c.doc_id, c.content, c.chunk_index, d.title, d.category
        FROM document_chunks c
        JOIN documents d ON d.id = c.doc_id
    `)

    index = new Bm25Index()
    index.add(rows.map(r => ({
        id: Number(r.id),
        docId: r.doc_id,
        index: r.chunk_index,
        title: r.title,
        category: r.category,
        content: r.content,
        // 摘要：截前 80 字并去掉换行，便于前端单行展示
        preview: r.content.slice(0, 80).replace(/\n/g, ' ') + '...',
    })))
    return index
}

/**
 * 文档增删后调用：丢掉旧索引，下次检索时重新从数据库装载。
 * 不在这里立刻重建，是为了避免"连续导入多篇文档"时每次都全量重建。
 */
export function invalidateBm25Index(): void {
    index = null
}