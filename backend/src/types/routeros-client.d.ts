/**
 * Types for `routeros-client` 1.1.2 (the package ships no usable typings).
 *
 * The important detail: `new RouterOSClient()` is only a connection factory.
 * The object that exposes `menu()` / `write()` is the client returned by
 * `connect()`. Menu paths may be written with spaces ("/system identity") or
 * with slashes ("/system/identity"); both work.
 */
declare module 'routeros-client' {
  /** A result row returned by RouterOS (`{ id: '*1', name: 'foo' }`). */
  export interface RosRecord {
    /** RouterOS `.id`. routeros-client 1.1.2 renames it to `id`. */
    id: string;
    /** Present when snake-case/camel-case rewriting is disabled. */
    '.id'?: string;
    [key: string]: string | undefined;
  }

  /** One menu, e.g. `client.menu('/ppp secret')`. */
  export interface RouterOSMenuItem {
    /** `print` — all rows matching the current filters. */
    get(): Promise<RosRecord[]>;
    /** `print` — first matching row, or `null` when there is none. */
    getOnly(): Promise<RosRecord | null>;
    /** Add a query filter; chainable. */
    where(key: string, value: string): RouterOSMenuItem;
    /** Add several query filters at once; chainable. */
    where(filters: Record<string, string>): RouterOSMenuItem;
    /** `add` — returns the command result, `ret` holds the new `.id`. */
    add(params: Record<string, unknown>): Promise<{ ret?: string } | undefined>;
    /** `set` — NOTE the argument order: data first, id second. */
    update(params: Record<string, unknown>, ids?: string | string[]): Promise<unknown>;
    /** `remove` the given `.id`(s). */
    remove(ids?: string | string[]): Promise<unknown>;
  }

  /** The connected client — this is what `connect()` resolves to. */
  export interface RouterOSAPI {
    menu(path: string): RouterOSMenuItem;
    write(commands: string[]): Promise<unknown>;
  }

  export interface RouterOSAPIOptions {
    host: string;
    user: string;
    password: string;
    port?: number;
    timeout?: number;
    keepalive?: boolean;
  }

  /** Connection factory — call `connect()` to obtain a {@link RouterOSAPI}. */
  export class RouterOSClient {
    constructor(options: RouterOSAPIOptions);
    connect(): Promise<RouterOSAPI>;
    close(): Promise<void>;
    on(event: 'error', listener: (err: Error) => void): this;
    on(event: string, listener: (...args: unknown[]) => void): this;
  }
}
