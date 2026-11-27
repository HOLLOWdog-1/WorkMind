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

/**
 * 全局错误处理中间件：统一返回 JSON 错误结构。
 * 注意：必须保留 4 个参数，Express 才会将其识别为错误处理器。
 * @param {Error & { status?: number, statusCode?: number }} err
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {Function} next
 */
function errorMiddleware(err, req, res, next) {
  // 响应已开始发送时交回 Express 默认处理，避免二次写入
  if (res.headersSent) {
    return next(err);
  }

  const status = Number(err.status || err.statusCode) || 500;

  console.error(JSON.stringify({
    traceId: req.traceId,
    message: err.message,
    stack: err.stack,
    timestamp: new Date().toISOString(),
  }));

  res.status(status).json({
    error: {
      message: status >= 500 ? '服务器内部错误' : err.message,
      traceId: req.traceId,
    },
  });
}

module.exports = { requestLogger, createTraceId, errorMiddleware };
