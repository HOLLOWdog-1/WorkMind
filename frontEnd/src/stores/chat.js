import request from '@/request'

/**
 * 简洁对话
 * @param {Object} body 请求参数，例如 { message: "你好" }
 * @param {Object} [config] 额外的请求配置
 */
export function easyChat(body, config = {}) {
  return request({
    url: '/chat/easyChat',
    method: 'post',
    body,
    // 全局超时为 10s，AI 生成可能更慢，这里单独放宽到 60s
    timeout: 60000,
    ...config,
  })
}
