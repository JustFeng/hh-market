const codes = {
  400: 'invalid_request', 401: 'unauthenticated', 403: 'forbidden', 404: 'not_found',
  409: 'conflict', 429: 'rate_limited', 503: 'unavailable',
} as const

export class ApiError extends Error {
  readonly status: keyof typeof codes
  readonly retryAfter: number | undefined
  constructor(status: keyof typeof codes, retryAfter?: number) {
    super(codes[status])
    this.status = status
    this.retryAfter = retryAfter
  }
}

export function requireInput(valid: unknown): asserts valid {
  if (!valid) throw new ApiError(400)
}
