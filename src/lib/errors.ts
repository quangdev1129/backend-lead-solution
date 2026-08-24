// Typed domain errors that carry an HTTP status. Services throw these; app.ts's error handler
// maps them to a response. Keeps route handlers free of status-code decisions and services free
// of Express (`res`) — services just describe *what* went wrong, routes/app.ts decide the wire shape.
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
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
  constructor(message: string) {
    super(422, message);
    this.name = 'UnprocessableError';
  }
}
