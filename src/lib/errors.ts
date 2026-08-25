// Typed domain errors that carry an HTTP status. Services throw these; app.ts's error handler
// maps them to a response. Keeps route handlers free of status-code decisions and services free
// of Express (`res`) — services just describe *what* went wrong, routes/app.ts decide the wire shape.
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    // Optional structured payload for cases where the client needs more than a message — e.g. A4's
    // "tell the client how much turnover is still outstanding" requirement.
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export class NotFoundError extends HttpError {
  constructor(message: string) {
    super(404, message);
    this.name = 'NotFoundError';
  }
}

export class UnprocessableError extends HttpError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(422, message, details);
    this.name = 'UnprocessableError';
  }
}

export class ConflictError extends HttpError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(409, message, details);
    this.name = 'ConflictError';
  }
}
