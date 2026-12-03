import { describe, it, expect } from 'vitest'
import { Bm25Index, tokenize } from '../src/services/rag/bm25.js'

describe('tokenize', () => {
  it('中文按 bigram 切', () => {
    expect(tokenize('年假')).toEqual(['年假'])
    expect(tokenize('年假政策')).toEqual(['年假', '假政', '政策'])
  })
  it('英文按词、忽略大小写', () => {
    expect(tokenize('RAG System')).toEqual(['rag', 'system'])
  })
})

describe('Bm25Index', () => {
  const index = new Bm25Index()
  index.add([
    { id: 1, docId: 'd1', index: 0, title: '年假', category: '制度', content: '入职满一年享有五天年假', preview: '' },
    { id: 2, docId: 'd2', index: 0, title: '报销', category: '财务', content: '报销需要发票和审批单', preview: '' },
  ])

  it('精确关键词命中第一', () => {
    const hits = index.search('年假', 2)
    expect(hits[0]!.docId).toBe('d1')
  })

  it('分类过滤生效', () => {
    const hits = index.search('报销', 2, '制度')
    expect(hits).toHaveLength(0)
  })

  it('无命中返回空数组', () => {
    expect(index.search('火星移民')).toEqual([])
  })
})