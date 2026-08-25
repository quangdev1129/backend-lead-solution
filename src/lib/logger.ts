export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';
export type LogContext = Record<string, unknown>;

const priority: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: Number.POSITIVE_INFINITY,
};

function configuredLevel(): LogLevel {
  const fallback: LogLevel = process.env.NODE_ENV === 'test' ? 'silent' : 'info';
  const candidate = process.env.LOG_LEVEL ?? fallback;
  return candidate in priority ? (candidate as LogLevel) : fallback;
}

function normalize(value: unknown): unknown {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  return value;
}

export function createLogger(
  minimumLevel: LogLevel,
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
) {
  function log(level: Exclude<LogLevel, 'silent'>, event: string, context: LogContext = {}): void {
    if (priority[level] < priority[minimumLevel]) return;

    // Observability must never change a money operation's outcome. In particular, a broken stdout
    // pipe after a committed transaction must not turn success into a 500 that invites a retry.
    try {
      write(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level,
          event,
          ...Object.fromEntries(Object.entries(context).map(([key, value]) => [key, normalize(value)])),
        }),
      );
    } catch {
      // A production collector should alert on missing log volume out of band; the request path
      // cannot safely recover from a failed sink and must continue.
    }
  }

  return {
    debug: (event: string, context?: LogContext) => log('debug', event, context),
    info: (event: string, context?: LogContext) => log('info', event, context),
    warn: (event: string, context?: LogContext) => log('warn', event, context),
    error: (event: string, context?: LogContext) => log('error', event, context),
  };
}

export const logger = createLogger(configuredLevel());
