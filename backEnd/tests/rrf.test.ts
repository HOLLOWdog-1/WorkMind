import { describe, it, expect } from 'vitest'
import { rrfFuse } from '../src/services/rag/rrf.js'

describe('rrfFuse', () => {
  it('两路都靠前的文档排第一', () => {
    const listA = [
      { key: 'a', item: 'A' }, { key: 'b', item: 'B' },
    ]
    const listB = [
      { key: 'b', item: 'B' }, { key: 'c', item: 'C' },
    ]
    const fused = rrfFuse([listA, listB], { k: 60, topN: 3 })
    expect(fused[0]!.item).toBe('B')   // B 在两路都是第一/第二
  })

  it('去重：同一 key 只出现一次', () => {
    const fused = rrfFuse([[{ key: 'a', item: 'A' }], [{ key: 'a', item: 'A' }]])
    expect(fused).toHaveLength(1)
    expect(fused[0]!.score).toBeCloseTo(2 / 61)
  })

  it('topN 截断', () => {
    const list = Array.from({ length: 10 }, (_, i) => ({ key: `k${i}`, item: i }))
    expect(rrfFuse([list], { topN: 3 })).toHaveLength(3)
  })
})