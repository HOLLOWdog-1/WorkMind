// server/scripts/compare-chunking.ts
// 用法：tsx scripts/compare-chunking.ts data/sample-docs/employee-handbook.md
import fs from 'fs/promises'
import { fixedChunks, recursiveChunks, headingChunks } from '../services/rag/chunk.js'

const QUERIES = [
  '入职满三年有几天年假',
  '病假需要什么证明',
  '报销流程要经过谁审批',
  '远程办公每周最多几天',
  '试用期多久',
]

function bigrams(text: string): Set<string> {
  const clean = text.replace(/[\s\p{P}]/gu, '')
  const grams = new Set<string>()
  for (let i = 0; i < clean.length - 1; i++) grams.add(clean.slice(i, i + 2))
  return grams
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0) return 0
  let hit = 0
  for (const g of a) if (b.has(g)) hit++
  return hit / a.size
}

function evaluate(name: string, chunks: string[]) {
  const grams = chunks.map(bigrams)
  let hit = 0
  for (const q of QUERIES) {
    const qg = bigrams(q)
    const ranked = grams
      .map((g, i) => ({ i, score: overlap(qg, g) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
    if (ranked.some(r => r.score >= 0.5)) hit++
  }
  const lens = chunks.map(c => c.length)
  return {
    name,
    count: chunks.length,
    avg: Math.round(lens.reduce((s, n) => s + n, 0) / (lens.length || 1)),
    min: Math.min(...lens),
    max: Math.max(...lens),
    hitRate: `${Math.round((hit / QUERIES.length) * 100)}%`,
  }
}

async function main() {
  const file = process.argv[2] ?? 'data/sample-docs/employee-handbook.md'
  const text = await fs.readFile(file, 'utf-8')

  const results = [
    evaluate('固定窗口 500/50', fixedChunks(text)),
    evaluate('递归分隔符 500/50', await recursiveChunks(text)),
    evaluate('Markdown 标题', headingChunks(text)),
  ]

  console.table(results)
  console.log('\n结论：命中率不是唯一指标——块太少会上下文不足，块太碎会丢语义。')
  console.log('生产选择：制度/手册类用「标题 + 递归兜底」；对话记录用「递归」；日志类用「固定窗口」。')
}

main().catch(e => {
  console.error(e)
  process.exitCode = 1
})