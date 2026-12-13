import * as crypto from "node:crypto";
import * as path from "node:path";
import {
  type AppError,
  type Result,
  type ReviewComment,
  ReviewCommentSchema,
  type ReviewFile,
  ReviewFileSchema,
  type ReviewStoreAdapter,
  err,
  ok,
} from "@inkshine/contracts";
import {
  type AppDirectories,
  readFileSnapshot,
  resolveAppDirectories,
  sha256Hex,
  writeFileAtomic,
} from "@inkshine/workspace-fs";
import * as v from "valibot";

export function formatReviewPromptMarkdown(comments: readonly ReviewComment[]): string {
  const open = comments.filter((c) => c.status === "open");
  if (open.length === 0) return "No open review comments.";

  const blocks = open.map((c) => {
    const lineRange =
      c.startLine === c.endLine ? `line ${c.startLine}` : `lines ${c.startLine}–${c.endLine}`;
    const quoted = c.excerpt
      .split(/\r?\n/)
      .map((l) => `> ${l}`)
      .join("\n");
    return `### \`${c.filePath}\` (${lineRange})\n${quoted}\n\n${c.body}`;
  });
  return `Please address the following review comments:\n\n${blocks.join("\n\n")}\n`;
}

export class CentralReviewStore implements ReviewStoreAdapter {
  private readonly dirs: AppDirectories;

  constructor(dirs: AppDirectories = resolveAppDirectories()) {
    this.dirs = dirs;
  }

  private storeDir(projectRoot: string): string {
    const projectHash = sha256Hex(path.resolve(projectRoot)).slice(0, 16);
    return path.join(this.dirs.data, "reviews", projectHash);
  }

  private storeFilePath(projectRoot: string): string {
    return path.join(this.storeDir(projectRoot), "review.json");
  }

  private async loadFile(projectRoot: string): Promise<Result<ReviewFile, AppError>> {
    const file = this.storeFilePath(projectRoot);
    const snap = await readFileSnapshot(file);
    if (!snap.ok) {
      if (snap.error._tag === "NotFoundError") {
        return ok({ schemaVersion: 1, comments: [] });
      }
      return snap;
    }

    let raw: unknown;
    try {
      raw = JSON.parse(snap.value.content);
    } catch (cause) {
      return err({ _tag: "ValidationError", message: `Corrupt review JSON: ${String(cause)}` });
    }

    const parsed = v.safeParse(ReviewFileSchema, raw);
    if (!parsed.success) {
      return err({
        _tag: "ValidationError",
        message: parsed.issues.map((i) => i.message).join("; "),
      });
    }
    return ok(parsed.output);
  }

  private async saveFile(projectRoot: string, data: ReviewFile): Promise<Result<void, AppError>> {
    const res = await writeFileAtomic(
      this.storeFilePath(projectRoot),
      `${JSON.stringify(data, null, 2)}\n`,
      null,
    );
    if (!res.ok) return res;
    return ok(undefined);
  }

  async listComments(projectRoot: string): Promise<Result<readonly ReviewComment[], AppError>> {
    const loaded = await this.loadFile(projectRoot);
    return loaded.ok ? ok(loaded.value.comments) : loaded;
  }

  async addComment(
    projectRoot: string,
    input: Omit<
      ReviewComment,
      "id" | "schemaVersion" | "projectRoot" | "excerptHash" | "status" | "createdAt" | "updatedAt"
    >,
  ): Promise<Result<ReviewComment, AppError>> {
    const loaded = await this.loadFile(projectRoot);
    if (!loaded.ok) return loaded;

    const now = new Date().toISOString();
    const candidate: ReviewComment = {
      ...input,
      id: crypto.randomUUID(),
      schemaVersion: 1,
      projectRoot: path.resolve(projectRoot),
      excerptHash: sha256Hex(input.excerpt).slice(0, 12),
      status: "open",
      createdAt: now,
      updatedAt: now,
    };

    const checked = v.safeParse(ReviewCommentSchema, candidate);
    if (!checked.success) {
      return err({
        _tag: "ValidationError",
        message: checked.issues.map((i) => i.message).join("; "),
      });
    }

    const saved = await this.saveFile(projectRoot, {
      schemaVersion: 1,
      comments: [...loaded.value.comments, checked.output],
    });
    return saved.ok ? ok(checked.output) : saved;
  }

  async setStatus(
    projectRoot: string,
    commentId: string,
    status: "open" | "resolved",
  ): Promise<Result<ReviewComment, AppError>> {
    const loaded = await this.loadFile(projectRoot);
    if (!loaded.ok) return loaded;

    let updated: ReviewComment | null = null;
    const nextComments = loaded.value.comments.map((c) => {
      if (c.id !== commentId) return c;
      updated = { ...c, status, updatedAt: new Date().toISOString() };
      return updated;
    });

    if (!updated) return err({ _tag: "NotFoundError", path: commentId });
    const saved = await this.saveFile(projectRoot, { schemaVersion: 1, comments: nextComments });
    return saved.ok ? ok(updated) : saved;
  }

  async deleteComment(projectRoot: string, commentId: string): Promise<Result<void, AppError>> {
    const loaded = await this.loadFile(projectRoot);
    if (!loaded.ok) return loaded;

    const nextComments = loaded.value.comments.filter((c) => c.id !== commentId);
    return this.saveFile(projectRoot, { schemaVersion: 1, comments: nextComments });
  }

  async exportPrompt(projectRoot: string, filePath?: string): Promise<Result<string, AppError>> {
    const loaded = await this.loadFile(projectRoot);
    if (!loaded.ok) return loaded;
    const filtered = filePath
      ? loaded.value.comments.filter((c) => c.filePath === filePath)
      : loaded.value.comments;
    return ok(formatReviewPromptMarkdown(filtered));
  }

  async exportReviewFile(
    projectRoot: string,
    filePath?: string,
  ): Promise<Result<{ readonly filePath: string; readonly markdown: string }, AppError>> {
    const promptRes = await this.exportPrompt(projectRoot, filePath);
    if (!promptRes.ok) return promptRes;
    const outPath = path.join(this.storeDir(projectRoot), "latest-review.md");
    const written = await writeFileAtomic(outPath, `${promptRes.value.trimEnd()}\n`, null);
    if (!written.ok) return written;
    return ok({ filePath: outPath, markdown: promptRes.value });
  }
}
