import 'dotenv/config'
import { HumanMessage, AIMessage } from '@langchain/core/messages'
import { ensureSession, appendMessages, getHistory, clearHistory } from './src/repositories/sessionRepo.js'
import { getProfile, upsertProfile, deleteProfile } from './src/repositories/profileRepo.js'
import { listPrompts, createPrompt, deletePrompt } from './src/services/prompt.js'
import { saveDocument, getDocument, loadVectorChunks, deleteDocument, documentStats } from './src/repositories/docRepo.js'
import { saveApprovalTask, getApprovalTask } from './src/repositories/approvalRepo.js'
import { closeDb } from './src/db/db.js'

async function main() {
  const sid = 'smoke-session'
  await clearHistory(sid)
  await ensureSession(sid, 'smoke-user', 'default')
  await appendMessages(sid, [new HumanMessage('你好'), new AIMessage('你好，有什么可以帮你')])
  const history = await getHistory(sid)
  console.log('session:', history.length, history.map(m => m._getType()).join(','))

  await upsertProfile('smoke-user', { summary: '冒烟测试用户', interests: ['测试'], preferences: [], facts: [] })
  console.log('profile:', await getProfile('smoke-user'))
  console.log('profile deleted:', await deleteProfile('smoke-user'))

  const prompts = await listPrompts()
  console.log('prompts:', prompts.length, prompts.map(p => p.id).join(','))
  const created = await createPrompt({ name: '冒烟', content: '测试内容' })
  console.log('prompt created:', created.ok, created.ok ? created.prompt.id : '')
  if (created.ok) console.log('prompt deleted:', (await deletePrompt(created.prompt.id)).ok)

  const docId = 'smoke-doc'
  await saveDocument({ id: docId, title: '冒烟文档', source: 'smoke', chunkSize: 500, chars: 6 }, [
    { index: 0, content: '第一段', embedding: [0.1, 0.2, 0.3] },
    { index: 1, content: '第二段', embedding: [0.3, 0.2, 0.1] },
  ])
  console.log('document:', await getDocument(docId))
  console.log('vector chunks:', (await loadVectorChunks()).filter(c => c.docId === docId).length)
  console.log('stats:', await documentStats())
  console.log('document deleted:', await deleteDocument(docId))

  await saveApprovalTask('smoke-task', { id: 'smoke-task', status: 'running', nodes: [] })
  console.log('approval:', await getApprovalTask('smoke-task'))

  await clearHistory(sid)
}

main()
  .catch((e) => { console.error('SMOKE FAILED', e); process.exitCode = 1 })
  .finally(() => closeDb())