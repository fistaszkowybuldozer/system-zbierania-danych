import { Router, type IRouter } from "express";
import { z } from "zod";
import {
  GetCaseWorkingNoteResponse,
  CreateDiscussionCommentBody,
  DeleteDiscussionCommentQueryParams,
  DeleteDiscussionCommentResponse,
  EditDiscussionCommentResponse,
  GetCaseWorkingNoteParams,
  ListDiscussionResponse,
  EditDiscussionCommentBody,
  ListDiscussionMentionCandidatesQueryParams,
  ListDiscussionMentionCandidatesResponse,
  SaveCaseWorkingNoteBody,
  SaveCaseWorkingNoteResponse,
} from "@workspace/api-zod";
import {
  createDiscussionComment,
  deleteDiscussionComment,
  DiscussionError,
  dispatchMentionPushes,
  editDiscussionComment,
  listDiscussion,
  listMentionCandidates,
  readCaseWorkingNote,
  saveCaseWorkingNote,
} from "../lib/discussion";

const router: IRouter = Router();
const id = z.coerce.number().int().positive().max(2147483647);
const entity = z.enum(["case", "record"]);
type DiscussionEntityType = z.infer<typeof entity>;
const entityParams = z.object({ entityType: entity, entityId: id });
const commentParams = z.object({ commentId: id });
const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
router.get("/discussion/:entityType/:entityId", async (req, res): Promise<void> => {
  const params = entityParams.parse(req.params);
  const query = pageQuery.parse(req.query);
  res.json(ListDiscussionResponse.parse(await listDiscussion(
    params.entityType as DiscussionEntityType,
    params.entityId,
    query.limit,
    query.offset,
  )));
});

router.post("/discussion/:entityType/:entityId", async (req, res): Promise<void> => {
  const params = entityParams.parse(req.params);
  const input = CreateDiscussionCommentBody.parse(req.body);
  const result = await createDiscussionComment({
    entityType: params.entityType as DiscussionEntityType,
    entityId: params.entityId,
    ...input,
  });
  dispatchMentionPushes(result.newMentionIds);
  res.status(201).json(ListDiscussionResponse.shape.entries.element.parse(result.comment));
});

router.get("/discussion/:entityType/:entityId/mention-candidates", async (req, res): Promise<void> => {
  const params = entityParams.parse(req.params);
  const query = ListDiscussionMentionCandidatesQueryParams.parse(req.query);
  res.json(ListDiscussionMentionCandidatesResponse.parse(await listMentionCandidates(
    params.entityType as DiscussionEntityType,
    params.entityId,
    query.query,
  )));
});

router.patch("/discussion/comments/:commentId", async (req, res): Promise<void> => {
  const { commentId } = commentParams.parse(req.params);
  const input = EditDiscussionCommentBody.parse(req.body);
  res.json(EditDiscussionCommentResponse.parse(
    await editDiscussionComment(commentId, input.expectedVersion, input.content),
  ));
});

router.delete("/discussion/comments/:commentId", async (req, res): Promise<void> => {
  const { commentId } = commentParams.parse(req.params);
  const { expectedVersion } = DeleteDiscussionCommentQueryParams.parse(req.query);
  res.json(DeleteDiscussionCommentResponse.parse(await deleteDiscussionComment(commentId, expectedVersion)));
});

router.get("/cases/:id/working-note", async (req, res): Promise<void> => {
  const { id: caseId } = GetCaseWorkingNoteParams.parse(req.params);
  res.json(GetCaseWorkingNoteResponse.parse(await readCaseWorkingNote(caseId)));
});

router.put("/cases/:id/working-note", async (req, res): Promise<void> => {
  const { id: caseId } = GetCaseWorkingNoteParams.parse(req.params);
  const input = SaveCaseWorkingNoteBody.parse(req.body);
  res.json(SaveCaseWorkingNoteResponse.parse(await saveCaseWorkingNote(
    caseId,
    input.content,
    input.expectedVersion,
  )));
});

router.use((error: unknown, _req: import("express").Request, res: import("express").Response, next: import("express").NextFunction) => {
  if (error instanceof DiscussionError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({ error: "Nieprawidłowe dane." });
    return;
  }
  next(error);
});

export default router;
