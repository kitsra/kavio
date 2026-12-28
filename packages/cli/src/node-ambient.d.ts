declare module "node:fs/promises" {
  export function readFile(path: string | URL, encoding: "utf8"): Promise<string>;
}

declare module "node:http" {
  export interface IncomingMessage {
    method?: string;
    url?: string;
  }

  export interface ServerResponse {
    statusCode: number;
    setHeader(name: string, value: string): void;
    end(value?: string): void;
  }

  export interface Server {
    address(): { port: number } | string | null;
    listen(port: number, hostname: string, callback: () => void): this;
  }

  export function createServer(
    handler: (request: IncomingMessage, response: ServerResponse) => void
  ): Server;
}

declare module "node:path" {
  export function resolve(...paths: string[]): string;
}

declare module "node:fs/promises" {
  interface PreviewStat { dev: number; ino: number; size: number; isFile(): boolean }
  export function realpath(path:string): Promise<string>;
  export function stat(path:string): Promise<PreviewStat>;
  export function open(path:string, flags:"r"): Promise<{
    stat():Promise<PreviewStat>; close():Promise<void>;
    createReadStream(options:{start:number;end:number;autoClose:true}): {
      once(event:"error",cb:()=>void):void; destroy():void;
      pipe(output:import("node:http").ServerResponse):void;
    };
  }>;
}
declare module "node:http" {
  export interface IncomingMessage { headers:{range?:string; host?:string} }
  export interface ServerResponse { destroyed:boolean; destroy():void; once(event:"close",cb:()=>void):void }
}
declare module "node:path" {
  export const sep:string;
  export function dirname(path:string):string;
  export function extname(path:string):string;
  export function relative(from:string,to:string):string;
  export function isAbsolute(path:string):boolean;
}
