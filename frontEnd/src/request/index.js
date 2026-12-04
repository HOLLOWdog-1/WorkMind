import axios from 'axios'

// 后端地址：优先读环境变量，方便部署时切换
export const BASE_URL = import.meta.env?.VITE_API_BASE_URL || 'http://localhost:3000'

// 访问凭证：构建时由 VITE_API_KEY 注入；为空则不带该请求头（本地开发）
export const API_KEY = import.meta.env?.VITE_API_KEY || ''
/** @type {Record<string, string>} */
export const AUTH_HEADERS = API_KEY ? { 'X-API-Key': API_KEY } : {}

const http = axios.create({
  baseURL: BASE_URL,
  timeout: 10000,
  headers: AUTH_HEADERS,
})

// 通用请求方法，支持两种调用方式：
// 1. 位置参数：request('/chat/easyChat', 'post', { message: '你好' })
// 2. axios 配置对象：request({ url: '/chat/easyChat', method: 'post', body: { message: '你好' } })
//    配置对象会透传给 axios；body 是 data 的别名，方便按业务语义书写请求体
const request = (urlOrConfig, method = 'get', data = {}, params = {}) => {
  if (typeof urlOrConfig === 'object' && urlOrConfig !== null) {
    const { body, ...config } = urlOrConfig
    return http({ ...config, data: body !== undefined ? body : config.data })
  }

  return http({ url: urlOrConfig, method, data, params })
}

export default request