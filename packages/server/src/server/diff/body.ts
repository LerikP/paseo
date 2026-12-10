import type { DiffBody } from "@getpaseo/protocol/binary-frames/index";
import type { ParsedDiffFile } from "@getpaseo/protocol/messages";

export function toDiffBody(file: Pick<ParsedDiffFile, "path" | "hunks">): DiffBody {
  const hunks = file.hunks.map((hunk) => ({
    oldStart: hunk.oldStart,
    oldCount: hunk.oldCount,
    newStart: hunk.newStart,
    newCount: hunk.newCount,
    lines: hunk.lines.map((line) => {
      if (!line.tokens) return { type: line.type, content: line.content };
      return {
        type: line.type,
        content: line.content,
        runs: line.tokens
          .filter((token) => token.text.length > 0)
          .map((token) => ({ style: token.style, length: token.text.length })),
      };
    }),
  }));
  return { path: file.path, hunks };
}
