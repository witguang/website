/** 带 HTTP 状态码的错误，server 统一转成 JSON。 */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}
