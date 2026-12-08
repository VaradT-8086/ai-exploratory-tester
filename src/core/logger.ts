import pc from 'picocolors';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(msg: string): void;
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
  /** A logger whose lines are prefixed with `[prefix]`, nested after any existing prefix. */
  child(prefix: string): Logger;
}

export interface LoggerOptions {
  /** Show debug lines (`--verbose`). */
  verbose?: boolean;
  /** Force colours on or off. Defaults to on when stderr is a TTY and NO_COLOR is unset. */
  color?: boolean;
  /** Line sink; defaults to stderr so stdout stays clean for machine-readable output. */
  write?: (line: string) => void;
}

/** Create a levelled logger that writes to stderr. */
export function createLogger(opts: LoggerOptions = {}): Logger {
  const verbose = opts.verbose ?? false;
  const color = opts.color ?? (Boolean(process.stderr.isTTY) && !process.env.NO_COLOR);
  const c = pc.createColors(color);
  const write = opts.write ?? ((line: string) => void process.stderr.write(`${line}\n`));

  const tag: Record<LogLevel, string> = {
    debug: c.dim('debug'),
    info: '',
    warn: c.yellow('warn'),
    error: c.red('error'),
  };

  const make = (prefixes: string[]): Logger => {
    const emit = (level: LogLevel, msg: string): void => {
      if (level === 'debug' && !verbose) return;
      const parts = [tag[level], ...prefixes.map((p) => c.cyan(`[${p}]`)), msg].filter(Boolean);
      const line = parts.join(' ');
      write(level === 'debug' ? c.dim(line) : line);
    };
    return {
      debug: (m) => emit('debug', m),
      info: (m) => emit('info', m),
      warn: (m) => emit('warn', m),
      error: (m) => emit('error', m),
      child: (prefix) => make([...prefixes, prefix]),
    };
  };

  return make([]);
}
