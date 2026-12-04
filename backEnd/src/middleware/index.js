'use strict';

const crypto = require('crypto');

/**
 * 生成 traceId
 * @returns {string}
 */
function createTraceId() {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return crypto.randomBytes(16).toString('hex');
}

/**
 * 请求日志中间件：生成 traceId，记录方法、路径、状态码、耗时
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {Function} next
 */
function requestLogger(req, res, next) {
  const traceId = req.headers['x-trace-id'] || createTraceId();
  const startAt = process.hrtime.bigint();

  req.traceId = traceId;
  res.setHeader('X-Trace-Id', traceId);

  const originalEnd = res.end;
  let logged = false;

  res.end = function patchedEnd(...args) {
    res.end = originalEnd;
    const durationMs = Number(process.hrtime.bigint() - startAt) / 1e6;

    if (!logged) {
      logged = true;
      const log = {
        traceId,
        method: req.method,
        path: req.originalUrl || req.url,
        statusCode: res.statusCode,
        durationMs: Number(durationMs.toFixed(2)),
        ip: req.ip,
        userAgent: req.headers['user-agent'],
        timestamp: new Date().toISOString(),
      };
      const line = JSON.stringify(log);
      if (res.statusCode >= 500) {
        console.error(line);
      } else if (res.statusCode >= 400) {
        console.warn(line);
      } else {
        console.log(line);
      }
    }

    return originalEnd.apply(res, args);
  };

  next();
}

// ── 错误分类表 ─────────────────────────────────────────────────

// HTTP 状态码 → [语义错误码, 默认中文文案]
const STATUS_INFO = {
  400: ['BAD_REQUEST', '请求参数有误'],
  401: ['UNAUTHORIZED', '未认证或登录状态已失效'],
  403: ['FORBIDDEN', '没有权限执行该操作'],
  404: ['NOT_FOUND', '请求的资源不存在'],
  405: ['METHOD_NOT_ALLOWED', '请求方法不被允许'],
  408: ['REQUEST_TIMEOUT', '请求超时，请重试'],
  409: ['CONFLICT', '请求与当前资源状态冲突'],
  413: ['PAYLOAD_TOO_LARGE', '请求体超过大小限制'],
  415: ['UNSUPPORTED_MEDIA_TYPE', '不支持的请求格式'],
  422: ['UNPROCESSABLE_ENTITY', '请求参数校验失败'],
  429: ['TOO_MANY_REQUESTS', '请求过于频繁，请稍后重试'],
  500: ['INTERNAL_ERROR', '服务器内部错误'],
  501: ['NOT_IMPLEMENTED', '该功能尚未实现'],
  502: ['BAD_GATEWAY', '上游服务返回异常'],
  503: ['SERVICE_UNAVAILABLE', '服务暂不可用，请稍后重试'],
  504: ['GATEWAY_TIMEOUT', '上游服务响应超时'],
};

// body-parser 的 err.type → [status, code, message]
// 来源：body-parser README 的 Errors 章节
const BODY_PARSER_ERRORS = {
  'entity.parse.failed': [400, 'INVALID_JSON', '请求体不是合法的 JSON，请检查格式'],
  'entity.verify.failed': [403, 'ENTITY_VERIFY_FAILED', '请求体校验失败'],
  'entity.too.large': [413, 'PAYLOAD_TOO_LARGE', '请求体超过大小限制'],
  'request.aborted': [400, 'REQUEST_ABORTED', '请求在传输过程中被中断'],
  'request.size.invalid': [400, 'INVALID_CONTENT_LENGTH', 'Content-Length 与实际请求体长度不一致'],
  'parameters.too.many': [413, 'TOO_MANY_PARAMETERS', '请求参数数量超过限制'],
  'encoding.unsupported': [415, 'UNSUPPORTED_CONTENT_ENCODING', '不支持的 Content-Encoding'],
  'charset.unsupported': [415, 'UNSUPPORTED_CHARSET', '不支持的字符集'],
  'stream.encoding.set': [500, 'STREAM_ENCODING_SET', '请求流编码被错误设置'],
  'stream.not.readable': [500, 'STREAM_NOT_READABLE', '请求流不可读取'],
};

// Node / 网络错误 code → [status, code, message]
const NETWORK_ERRORS = {
  ETIMEDOUT: [504, 'UPSTREAM_TIMEOUT', '上游服务响应超时'],
  ESOCKETTIMEDOUT: [504, 'UPSTREAM_TIMEOUT', '上游服务响应超时'],
  ECONNREFUSED: [502, 'UPSTREAM_UNREACHABLE', '无法连接上游服务'],
  ECONNRESET: [502, 'UPSTREAM_CONNECTION_RESET', '上游服务连接被重置'],
  ENOTFOUND: [502, 'UPSTREAM_UNREACHABLE', '上游服务地址无法解析'],
  EAI_AGAIN: [503, 'UPSTREAM_DNS_TEMPORARY', '上游服务地址解析暂时失败'],
  EPIPE: [502, 'UPSTREAM_CONNECTION_CLOSED', '上游服务连接已关闭'],
};

/** 查询状态码对应的 [code, message]，未收录的 4xx 给出带状态码的兜底文案 */
function getStatusInfo(status) {
  if (STATUS_INFO[status]) return STATUS_INFO[status];
  if (status >= 500) return STATUS_INFO[500];
  return ['HTTP_ERROR', `请求失败（HTTP ${status}）`];
}

/**
 * 把任意错误归类为 { status, code, message, expose, source }
 * source 用于日志定位：body-parser / ai / network / client / app / unknown
 */
function classifyError(err) {
  // 1. 请求体解析错误：按 err.type 精确识别，报错最明确
  if (err && typeof err.type === 'string' && BODY_PARSER_ERRORS[err.type]) {
    const [status, code, message] = BODY_PARSER_ERRORS[err.type];
    return { status, code, message, expose: true, source: 'body-parser' };
  }

  // 2. 上游 AI 服务错误（OpenAI SDK：APIError 带 status/headers/request_id）
  const ctorName = String(err?.constructor?.name || err?.name || '');
  const looksUpstream =
    /API(Error|Connection|UserAbort)/.test(ctorName) ||
    (typeof err?.status === 'number' && err?.headers && typeof err.headers === 'object');

  if (looksUpstream) {
    if (ctorName.includes('UserAbort')) {
      return { status: 499, code: 'CLIENT_CLOSED_REQUEST', message: '客户端已断开连接', expose: false, source: 'client' };
    }
    if (ctorName.includes('Timeout')) {
      return { status: 504, code: 'UPSTREAM_TIMEOUT', message: 'AI 服务响应超时，请稍后重试', expose: true, source: 'ai' };
    }
    if (ctorName.includes('Connection')) {
      return { status: 502, code: 'UPSTREAM_UNREACHABLE', message: '无法连接 AI 服务，请稍后重试', expose: true, source: 'ai' };
    }
    if (err.status === 401 || err.status === 403) {
      return { status: 502, code: 'UPSTREAM_AUTH_ERROR', message: 'AI 服务认证失败，请检查服务端密钥配置', expose: true, source: 'ai' };
    }
    if (err.status === 429) {
      return { status: 503, code: 'UPSTREAM_RATE_LIMITED', message: 'AI 服务请求过于频繁，请稍后重试', expose: true, source: 'ai' };
    }
    if (err.status >= 500) {
      return { status: 502, code: 'UPSTREAM_ERROR', message: 'AI 服务暂时不可用，请稍后重试', expose: true, source: 'ai' };
    }
    return { status: 502, code: 'UPSTREAM_REJECTED', message: 'AI 服务拒绝了本次请求，请检查模型参数配置', expose: true, source: 'ai' };
  }

  // 3. Node 网络错误
  if (err && typeof err.code === 'string' && NETWORK_ERRORS[err.code]) {
    const [status, code, message] = NETWORK_ERRORS[err.code];
    return { status, code, message, expose: true, source: 'network' };
  }

  // 4. 客户端主动断开：通常已无法写响应，只记录
  if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
    return { status: 499, code: 'CLIENT_CLOSED_REQUEST', message: '客户端已断开连接', expose: false, source: 'client' };
  }

  // 5. 显式设置了状态码的错误（路由 / 中间件主动抛出）
  const explicitStatus = Number(err?.status ?? err?.statusCode);
  if (Number.isInteger(explicitStatus) && explicitStatus >= 400 && explicitStatus <= 599) {
    const [defaultCode, defaultMessage] = getStatusInfo(explicitStatus);
    const code = typeof err?.code === 'string' && err.code ? err.code : defaultCode;
    const message =
      typeof err?.message === 'string' && err.message ? err.message : defaultMessage;
    return {
      status: explicitStatus,
      code,
      message,
      // 4xx 的 message 是给调用方看的；5xx 默认不外露，生产环境用中性文案
      expose: explicitStatus < 500,
      source: 'app',
    };
  }

  // 6. 兜底
  return { status: 500, code: 'INTERNAL_ERROR', message: '服务器内部错误', expose: false, source: 'unknown' };
}

/**
 * 构造带状态码和业务错误码的 Error，抛出后由 errorMiddleware 统一处理
 * @example throw createHttpError(400, 'MISSING_MESSAGE', '缺少 message 参数')
 */
function createHttpError(status, code, message, details) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  if (details && typeof details === 'object') err.details = details;
  return err;
}

/** 只把对排查有用的字段放进 details，避免把内部对象整体抛给客户端 */
function buildDetails(err, classification) {
  // 调用方通过 createHttpError(..., details) 传入的自定义细节
  const details = err?.details && typeof err.details === 'object' ? { ...err.details } : {};

  if (classification.source === 'body-parser') {
    if (err.type) details.type = err.type;
    if (typeof err.length === 'number') details.length = err.length;
    if (err.charset) details.charset = err.charset;
    if (err.encoding) details.encoding = err.encoding;
  } else if (classification.source === 'ai') {
    if (typeof err.status === 'number') details.upstreamStatus = err.status;
    if (err.request_id) details.upstreamRequestId = err.request_id;
    if (typeof err.code === 'string') details.upstreamCode = err.code;
  }

  return Object.keys(details).length > 0 ? details : undefined;
}

/**
 * 全局错误处理中间件：统一返回 JSON 错误结构。
 * 注意：必须保留 4 个参数，Express 才会将其识别为错误处理器。
 * @param {Error & { status?: number, statusCode?: number, type?: string, code?: string }} err
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {Function} next
 */
function errorMiddleware(err, req, res, next) {
  // 响应已开始发送（例如 SSE 已推流）时交回 Express 默认处理，避免二次写入
  if (res.headersSent) {
    return next(err);
  }

  const classification = classifyError(err);
  const { status, code, expose, source } = classification;
  const isProduction = process.env.NODE_ENV === 'production';
  const [, defaultMessage] = getStatusInfo(status);

  // 生产环境的 5xx 不暴露原始 message；4xx 和开发环境保留具体原因
  const message = expose || !isProduction ? classification.message || defaultMessage : defaultMessage;
  const traceId = req.traceId || createTraceId();

  const logEntry = {
    traceId,
    method: req.method,
    path: req.originalUrl || req.url,
    status,
    code,
    source,
    errName: err?.name,
    errType: err?.type,
    errCode: typeof err?.code === 'string' ? err.code : undefined,
    message: err?.message,
    timestamp: new Date().toISOString(),
  };

  if (status >= 500) {
    logEntry.stack = err?.stack;
    console.error(JSON.stringify(logEntry));
  } else if (status !== 499) {
    console.warn(JSON.stringify(logEntry));
  }

  // 客户端已断开，响应写不出去，直接结束
  if (status === 499) {
    return res.end();
  }

  const body = {
    error: {
      code,
      message,
      status,
      traceId,
    },
  };

  const details = buildDetails(err, classification);
  if (details) body.error.details = details;

  // 开发环境补充原始信息与堆栈，便于定位问题
  if (!isProduction) {
    if (err?.message && err.message !== message) body.error.originalMessage = err.message;
    if (err?.stack && status >= 500) body.error.stack = err.stack;
  }

  res.status(status).json(body);
}

// ── 最简 API Key 鉴权 ─────────────────────────────────────────
// API_KEY 未配置时不校验（本地开发）；配置后 /health 放行，其余接口要求 X-API-Key
function apiKeyAuth(req, res, next) {
  const expected = process.env.API_KEY;
  if (!expected) return next();
  if (req.path === '/health' || req.path.startsWith('/health/')) return next();
  if (req.headers['x-api-key'] !== expected) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: '缺少或错误的 X-API-Key',
        status: 401,
        traceId: req.traceId,
      },
    });
  }
  next();
}

module.exports = { requestLogger, createTraceId, apiKeyAuth, errorMiddleware, classifyError, createHttpError };