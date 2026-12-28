declare module "node:http" {
  export interface IncomingMessage {
    method?: string;
    headers: { range?: string };
    url?: string;
  }

  export interface ServerResponse {
    statusCode: number;
    destroyed: boolean;
    destroy(): void;
    once(event: "close", callback: () => void): void;
    setHeader(name: string, value: string): void;
    end(value?: string | Uint8Array): void;
  }

  export interface Server {
    address(): { port: number } | string | null;
    listen(port: number, hostname: string, callback: () => void): this;
    close(callback?: (error?: Error) => void): this;
  }

  export function createServer(
    handler: (request: IncomingMessage, response: ServerResponse) => void
  ): Server;
}

declare module "node:fs/promises" {
  export function link(source: string, destination: string): Promise<void>;
  export function access(path: string | URL, mode?: number): Promise<void>;
  export function readFile(path: string | URL, encoding: "utf8"): Promise<string>;
  export function readFile(path: string | URL): Promise<Uint8Array>;
  export function writeFile(path: string | URL, data: string | Uint8Array): Promise<void>;
  export function mkdir(path: string | URL, options?: { recursive?: boolean }): Promise<string | undefined>;
  export function mkdtemp(prefix: string): Promise<string>;
  export function rm(path: string | URL, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  export function stat(path: string | URL): Promise<{ size: number; dev: number; ino: number; isFile(): boolean }>;
  export function realpath(path: string): Promise<string>;
  export function open(path: string, flags: number): Promise<{
    stat(): ReturnType<typeof stat>;
    createReadStream(options: { start: number; end: number; autoClose: true }): {
      once(event: "error", callback: () => void): void;
      destroy(): void;
      pipe(output: import("node:http").ServerResponse): void;
    };
    read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{bytesRead:number}>;
    close(): Promise<void>;
  }>;
}

declare module "node:fs" {
  export function createReadStream(path: string, options: { highWaterMark: number }): AsyncIterable<Uint8Array>;
  export const constants: { X_OK: number; O_RDONLY: number; O_NOFOLLOW: number; O_NONBLOCK: number };
}

declare module "node:path" {
  export const sep: string;
  export function relative(from:string, to:string): string;
  export function extname(path:string): string;
  export function isAbsolute(path: string): boolean;
  export function resolve(...paths: string[]): string;
  export function join(...paths: string[]): string;
  export function dirname(path: string): string;
}

declare module "node:process" {
  export const env: Record<string, string | undefined>;
  export const platform: string;
  export function kill(pid: number, signal?: string): boolean;
}

declare module "node:os" {
  export function tmpdir(): string;
  export function availableParallelism(): number;
}

declare module "node:child_process" {
  export function spawn(command: string, args: readonly string[], options: {
    stdio: ["ignore", "pipe", "pipe"];
  }): {
    stdout: { on(event: "data", listener: (chunk: Uint8Array) => void): void };
    stderr: { on(event: "data", listener: (chunk: Uint8Array) => void): void };
    kill(signal: string): boolean;
    on(event: "close", listener: (code: number | null) => void): void;
    on(event: "error", listener: (error: Error) => void): void;
  };
  export function spawn(command: string, args: readonly string[], options?: { detached?: boolean; env?: Record<string, string | undefined> }): unknown;
  export function execSync(command: string, options?: unknown): { toString(): string };
  export function execFileSync(
    command: string,
    args: readonly string[],
    options: { encoding: "utf8"; timeout?: number; stdio: ["ignore", "pipe", "ignore"] }
  ): string;
}

declare module "node:process" {
  const process: {
    env: Record<string, string | undefined>;
    platform: string;
  };
  export default process;
}

declare module "ffmpeg-static" {
  const ffmpegPath: string | null;
  export default ffmpegPath;
}

declare module "node:buffer" {
  export const Buffer: {
    from(data: Uint8Array): Uint8Array;
    from(data: string, encoding: "base64"): Uint8Array;
  };
}

declare module "node:crypto" {
  export interface Hash {
    update(data: Uint8Array | string): Hash;
    digest(encoding: "hex"): string;
  }
  export function createHash(algorithm: string): Hash;
}

declare module "node:fs/promises" {
  export function rmdir(path: string): Promise<void>;
}
declare module "node:child_process" {
  export function execFile(command: string, args: readonly string[], options: {
    encoding: "utf8"; timeout: number; signal?: AbortSignal;
  }, callback: (error: Error | null, stdout: string) => void): void;
}
declare module "node:fs/promises" {
  export function rename(source: string, destination: string): Promise<void>;
}
declare module "node:zlib" {
  export function deflateRawSync(data: Uint8Array, options: { level: number }): Uint8Array;
  export function inflateRawSync(data: Uint8Array, options: { maxOutputLength: number }): Uint8Array;
}
