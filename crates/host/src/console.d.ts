/** The same as `log`, under the names most people type. */
declare namespace console {
  /** Writes a line at debug level. The same as `log.debug`. */
  function debug(...values: unknown[]): void;
  /** Writes a line at info level. The same as `log.info`. */
  function log(...values: unknown[]): void;
  /** Writes a line at info level. The same as `log.info`. */
  function info(...values: unknown[]): void;
  /** Writes a line at warning level. The same as `log.warn`. */
  function warn(...values: unknown[]): void;
  /** Writes a line at error level. The same as `log.error`. */
  function error(...values: unknown[]): void;
}
