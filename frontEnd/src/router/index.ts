import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      redirect: '/chat',
    },
    {
      path: '/chat',
      name: 'chat',
      component: () => import('../views/chat/index.vue'),
      meta: { title: '对话' },
    },
    {
      path: '/knowledge',
      name: 'knowledge',
      component: () => import('../views/knowledge/index.vue'),
      meta: { title: '知识库' },
    },
    {
      path: '/agent',
      name: 'agent',
      component: () => import('../views/agent/index.vue'),
      meta: { title: '智能体' },
    },
    {
      path: '/prompt',
      name: 'prompt',
      component: () => import('../views/prompt/index.vue'),
      meta: { title: '提示词' },
    },
    {
      path: '/workflow',
      name: 'workflow',
      component: () => import('../views/workflow/index.vue'),
      meta: { title: '工作流' },
    },
    {
      path: '/erp',
      name: 'erp',
      component: () => import('../views/erp/index.vue'),
      meta: { title: 'ERP' },
    },
    {
      path: '/monitor',
      name: 'monitor',
      component: () => import('../views/monitor/index.vue'),
      meta: { title: '监控' },
    },
  ],
})

export default router
