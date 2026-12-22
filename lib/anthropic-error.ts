export class AnthropicError extends Error {
  status: number;
  code: string;
  retryAfter?: number;
  constructor(
    message: string,
    status = 500,
    code = "anthropic_error",
    retryAfter?: number,
  ) {
    super(message);
    this.name = "AnthropicError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}
