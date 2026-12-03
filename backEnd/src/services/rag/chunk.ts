// server/src/services/rag/chunk.ts
/**
 * 文档切片（chunking）的三种基础策略
 *
 * 为什么要切片？
 *   1. embedding 模型和 LLM 都有上下文长度限制，整篇文档塞不进去；
 *   2. 检索需要"小块精确命中"，块太大主题混杂，向量会被平均掉，召回不准；
 *   3. 块太小又会丢失上下文，模型拿到半句话无法回答。
 *   所以切片是在「语义完整」和「检索精度」之间找平衡。
 *
 * 三个参数：
 *   - chunkSize    每个切片的目标长度（按字符数算，中文一词约 1~2 字）
 *   - chunkOverlap 相邻切片重叠的字符数，防止一句话正好被切断
 *   - 分隔符       优先在哪里断开，决定语义保留程度
 *
 * 注意：本文件是「切片策略对比实验」用的；
 *      线上真正入库的切片函数是 services/rag.js 里的 chunkText（单遍扫描版）。
 */
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters'

export interface ChunkOptions {
    /** 每个切片的目标字符数，默认 500 */
    chunkSize?: number
    /** 相邻切片重叠的字符数，默认 50 */
    chunkOverlap?: number
}

/**
 * 策略 A：固定窗口切分（最朴素）
 *
 * 做法：从第 0 个字符开始，每次前进 `chunkSize - chunkOverlap` 个字符，
 *      取长度为 `chunkSize` 的窗口，直到覆盖全文。
 *
 * 例：chunkSize=500、chunkOverlap=50 → 第 1 块 [0,500)，第 2 块 [450,950)……
 *     两块的 450~500 这 50 个字是重叠的。
 *
 * 优点：实现最简单、速度最快、切片长度可控。
 * 缺点：完全不看语义，可能把一句话、一个表格从中间劈开。
 * 适用：日志、流水账这类没有明显段落结构的文本。
 */
export function fixedChunks(text: string, { chunkSize = 500, chunkOverlap = 50 }: ChunkOptions = {}) {
    if (chunkSize <= 0) throw new Error('chunkSize 必须大于0')

    // 步长 = 窗口大小 - 重叠长度；重叠 >= chunkSize 会导致原地打转，所以至少前进 1 格
    const step = Math.max(1, chunkSize - chunkOverlap)
    const out: string[] = []

    for (let i = 0; i < text.length; i += step) {
        // 切出来可能首尾有空白，trim 后为空就丢弃（例如全是换行的位置）
        const piece = text.slice(i, i + chunkSize).trim()
        if (piece) out.push(piece)

        // 已经取到文末，结束；否则下一轮从 i + step 继续（形成重叠）
        if (i + chunkSize >= text.length) break
    }

    return out
}

/**
 * 策略 B：递归字符切分（LangChain 常用）
 *
 * 做法：按分隔符优先级从大到小尝试：
 *       段落 "\n\n" → 换行 "\n" → 句号 "。" → 分号 "；" → 逗号 "，" → 空格 → 单字符 ""
 *
 * 效果：先按段落切；某段仍然超过 chunkSize，再按句号切；还超就继续降级……
 *       尽量让切片边界落在"自然的语义边界"上，实在没办法才硬切。
 *
 * 优点：通用性最好，句子完整性明显好于固定窗口。
 * 缺点：块长度不完全均匀；对 Markdown 标题结构不敏感。
 * 适用：普通文章、对话记录、没有强标题结构的文档。
 */
export async function recursiveChunks(
    text: string,
    { chunkSize = 500, chunkOverlap = 50 }: ChunkOptions = {}
) {
    const spliter = new RecursiveCharacterTextSplitter({
        // separators 的顺序就是"优先尝试的顺序"，最后一项 '' 表示逐字符兜底
        separators: ['\n\n', '\n', '。', '；', '，', ' ', ''],
        chunkSize,
        chunkOverlap,
    })

    // createDocuments 返回 LangChain 的 Document 对象，这里只要正文
    const docs = await spliter.createDocuments([text])
    return docs.map(d => d.pageContent).filter(Boolean)
}

/**
 * 策略 C：按 Markdown 标题切分
 *
 * 做法：遇到 # ~ ###### 标题就"归档当前块、另起一块"，
 *       每块 = 标题 + 该标题下的正文。这样标题会成为切片的上下文，
 *       避免"第三条：……"这种脱离标题就看不懂的片段。
 *
 * 优点：章节语义最完整，特别适合手册、规章制度、产品文档。
 * 缺点：只对有标题结构的文档有效；某一章过长时仍需二次切分。
 * 适用：Markdown 手册、制度文件、API 文档。
 */
export function headingChunks(text: string): string[] {
    const lines = text.split('\n')
    const out: string[] = []

    // current 是"当前标题下已累积的正文行"，currentTitle 是当前标题
    let current: string[] = []
    let currentTitle: string = ''

    // 把当前累积的正文收尾成一个切片
    const flush = () => {
        const body = current.join('\n').trim()
        // 标题放在正文前面，作为该切片的上下文；没有标题时用 '1' 占位
        if (body) out.push((currentTitle ? `${currentTitle}\n` : '1') + body)
        current = []
    }

    for (const line of lines) {
        // 匹配 1~6 个 # 开头的 Markdown 标题：#{1,6} 表示 # 重复 1 到 6 次
        if (/^#{1,6}\s+/.test(line)) {
            // 新标题出现 → 上一块结束
            flush()
            currentTitle = line.trim()
        } else {
            current.push(line)
        }
    }

    // 文件末尾没有下一个标题，手动收尾
    flush()

    // 兜底：单块仍然超过 1200 字，再用固定窗口二次切分，避免块过大
    return out.flatMap(c => (c.length > 1200 ? fixedChunks(c, { chunkSize: 800, chunkOverlap: 80 }) : [c]))
}