import { z } from "zod";

export const ForgeMergeMethodSchema = z.enum(["merge", "squash", "rebase"]);
export type ForgeMergeMethod = z.infer<typeof ForgeMergeMethodSchema>;

export const PluginReviewStatusSchema = z.object({
  checksAvailable: z.boolean().optional(),
  iterationId: z.string().optional(),
  hasUnpublishedChanges: z.boolean().optional(),
  autoMergeEnabled: z.boolean().optional(),
  mergeMethods: z.array(ForgeMergeMethodSchema).optional(),
  autoMergeMethods: z.array(ForgeMergeMethodSchema).optional(),
});
export type PluginReviewStatus = z.infer<typeof PluginReviewStatusSchema>;

const threadRef = z.object({ threadId: z.string().min(1), iterationId: z.string().optional() });
export const ForgeReviewActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("publish"), iterationId: z.string().optional() }),
  z.object({
    kind: z.enum(["merge", "enableAutoMerge"]),
    method: ForgeMergeMethodSchema.optional(),
    iterationId: z.string().optional(),
  }),
  z.object({ kind: z.literal("disableAutoMerge") }),
  z.object({ kind: z.literal("comment"), body: z.string().min(1) }),
  threadRef.extend({ kind: z.literal("reply"), body: z.string().min(1) }),
  threadRef.extend({ kind: z.literal("resolve") }),
]);
export type ForgeReviewAction = z.infer<typeof ForgeReviewActionSchema>;

const comment = z.object({
  id: z.string().min(1),
  author: z.string(),
  body: z.string(),
  createdAt: z.number(),
});
export const ForgeDiscussionPageSchema = z.object({
  threads: z.array(
    threadRef.extend({
      resolved: z.boolean(),
      anchor: z
        .object({
          path: z.string().min(1),
          side: z.enum(["base", "head"]),
          startLine: z.number().int().positive(),
          endLine: z.number().int().positive(),
        })
        .optional(),
      comment,
      replies: z.array(comment),
    }),
  ),
  nextCursor: z.string().min(1).nullable(),
});
export type ForgeDiscussionPage = z.infer<typeof ForgeDiscussionPageSchema>;
