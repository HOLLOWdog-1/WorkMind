import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters'

export interface ChunkOptions {
    chunkSize?: number
    chunkOverlap?: number
}

// 策划a 固定窗口，含重叠，最容易实现，最伤语义
export function fixedChunks(text: string, { chunkSize = 500, chunkOverlap = 50 }: ChunkOptions = {}) {
    if (chunkSize <= 0) throw new Error('chunkSize 必须大于0')
    const step = Math.max(1, chunkSize - chunkOverlap)
    const out: string[] = []

    for (let i = 0; i < text.length; i += step) {
        const piece = text.slice(i, i + chunkSize).trim()
        if (piece) out.push(piece)
        if (i + chunkSize >= text.length) break
    }

    return out
}


// 测量b，按照段落标点地柜切，尽量保持句子完整
export async function recursiveChunks(
    text: string,
    { chunkSize = 500, chunkOverlap = 50 }: ChunkOptions = {}
) {
    const spliter = new RecursiveCharacterTextSplitter({
        chunkSize, chunkOverlap, separators: ['\n\n', '\n', '。', '；', '，', ' ', ''],

    })

    const docs = await spliter.createDocuments([text])
    return docs.map(d => d.pageContent).filter(Boolean)
}

// 策略c 按照markdown标题切，标题即是上下文编辑（适合手册，制度文档）
export function headingChunks(text: string): string[] {
    const lines = text.split('\n')
    const out: string[] = []
    let current: string[] = []
    let currentTitle: string = ''

    const flush = () => {
        const body = current.join('\n'.trim())

        if (body) out.push((currentTitle ? `${currentTitle}\n` : '1') + body)

        current = []
    }

    for (const line of lines) {
        if (/^#(1,6)\s+/.test(line)) {
            flush()
            currentTitle = line.trim()
        } else {
            current.push(line)
        }
    }

    flush()


    return out.flatMap(c => (c.length > 1200 ? fixedChunks(c, { chunkSize: 800, chunkOverlap: 80 }) : [c]))

}