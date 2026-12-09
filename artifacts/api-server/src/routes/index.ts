import { Router, type IRouter } from "express";
import healthRouter from "./health";
import usersRouter from "./users";
import rolesRouter from "./roles";
import tagsRouter from "./tags";
import recordsRouter from "./records";
import objectTypesRouter from "./objectTypes";
import reportsRouter from "./reports";
import ocrRouter from "./ocr";
import notificationsRouter from "./notifications";
import recordViewsRouter from "./recordViews";
import workspacesRouter from "./workspaces";
import organizationRouter from "./organization";
import workflowsRouter from "./workflows";
import documentVersionsRouter, { documentPreviewStreamRouter } from "./documentVersions";
import { requireAuth } from "../middlewares/auth";
import { requireWorkspace } from "../middlewares/workspace";

const router: IRouter = Router();

router.use(healthRouter);
router.use(workspacesRouter);
router.use(documentPreviewStreamRouter);
router.use(requireAuth, requireWorkspace);
router.use(usersRouter);
router.use(rolesRouter);
router.use(tagsRouter);
router.use(organizationRouter);
router.use(workflowsRouter);
router.use(recordsRouter);
router.use(documentVersionsRouter);
router.use(objectTypesRouter);
router.use(reportsRouter);
router.use(ocrRouter);
router.use(notificationsRouter);
router.use(recordViewsRouter);

export default router;
