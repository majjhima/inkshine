export type Brand<T, Name extends string> = T & { readonly __brand: Name };

export type AbsolutePath = Brand<string, "AbsolutePath">;
export type RelativePath = Brand<string, "RelativePath">;
export type ContentHash = Brand<string, "ContentHash">;
export type WindowId = Brand<string, "WindowId">;
export type CommentId = Brand<string, "CommentId">;

export type AppError =
  | { readonly _tag: "NotFoundError"; readonly path: string }
  | {
      readonly _tag: "ConflictError";
      readonly path: string;
      readonly expectedHash: string;
      readonly actualHash: string;
      readonly diskContent?: string;
    }
  | { readonly _tag: "PathEscapeError"; readonly path: string; readonly root: string }
  | { readonly _tag: "ValidationError"; readonly message: string }
  | { readonly _tag: "IoError"; readonly path: string; readonly cause: string }
  | { readonly _tag: "UnsupportedError"; readonly message: string };
