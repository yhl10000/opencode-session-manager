import { z } from "zod";
import type { UiMessage } from "../i18n/messages";

export const projectSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    path: z.string(),
  })
  .readonly();
export const sessionSchema = z
  .object({
    id: z.string(),
    projectId: z.string(),
    title: z.string(),
    directory: z.string(),
    createdAt: z.number().finite(),
    updatedAt: z.number().finite(),
    messageCount: z.number().int().nonnegative(),
    model: z.string().nullable(),
    provider: z.string().nullable(),
    tokens: z.number().nonnegative().nullable(),
    parentId: z.string().nullable(),
  })
  .readonly();
export const catalogSchema = z
  .object({
    databasePath: z.string(),
    opencodeVersion: z.string(),
    projects: z.array(projectSchema).readonly(),
    sessions: z.array(sessionSchema).readonly(),
  })
  .readonly();
export const previewMessageSchema = z
  .object({
    id: z.string(),
    role: z.string(),
    text: z.string(),
    createdAt: z.number().finite(),
  })
  .readonly();
export const detailSchema = z
  .object({
    session: sessionSchema,
    preview: z.array(previewMessageSchema).readonly(),
    previewTruncated: z.boolean(),
  })
  .readonly();
export const forkPointsSchema = z
  .object({
    messages: z.array(previewMessageSchema).readonly(),
    nextBeforeSeq: z.number().int().nullable(),
  })
  .readonly();
export const forkResultSchema = z
  .object({
    catalog: catalogSchema,
    sessionId: z.string(),
  })
  .readonly();

export type Project = z.infer<typeof projectSchema>;
export type SessionSummary = z.infer<typeof sessionSchema>;
export type Catalog = z.infer<typeof catalogSchema>;
export const deleteResultSchema = z
  .object({
    catalog: catalogSchema,
    deletedIds: z.array(z.string()).readonly(),
    errors: z.array(z.string()).readonly(),
  })
  .readonly();
export type SessionDetail = z.infer<typeof detailSchema>;
export type PreviewMessage = z.infer<typeof previewMessageSchema>;
export type ForkPoints = z.infer<typeof forkPointsSchema>;
export type ForkResult = z.infer<typeof forkResultSchema>;
export type SortOrder = "activity" | "name";
export type LaunchMode = "tab" | "window";
export type Resource<T> =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: UiMessage }
  | { readonly status: "ready"; readonly data: T };

export function isV2OpenCodeVersion(version: string): boolean {
  return /^(?:opencode\s+)?v?2(?:\.\d+)+(?:[-+].*)?$/i.test(version.trim());
}

export function assertNever(value: never): never {
  throw new TypeError(`Unexpected variant: ${String(value)}`);
}
