export declare const USAGE: string;
export declare function parseArgs(
  argv: string[],
): { help: true } | { version: true } | { error: string } | { targets: string[] };
