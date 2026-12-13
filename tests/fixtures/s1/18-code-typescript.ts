export type Brand<T, Name extends string> = T & { readonly __brand: Name };
export type FilePath = Brand<string, "FilePath">;

export interface DocumentSnapshot {
  readonly path: FilePath;
  readonly content: string;
  readonly sha256: string;
}

export function hashLineWindow(lines: readonly string[], start: number, end: number): string {
  const slice = lines.slice(Math.max(0, start - 1), end);
  let hash = 2166136261;
  for (const line of slice) {
    for (let i = 0; i < line.length; i += 1) {
      hash ^= line.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
