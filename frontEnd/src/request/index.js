import axios from 'axios'

const http = axios.create({
  baseURL: 'http://localhost:3000',
  timeout: 10000,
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
