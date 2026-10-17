import { Router, type IRouter } from "express";
import healthRouter from "./health";
import usersRouter from "./users";
import rolesRouter from "./roles";
import tagsRouter from "./tags";
import recordsRouter from "./records";
import reportsRouter from "./reports";
import ocrRouter from "./ocr";
import notificationsRouter from "./notifications";
import recordViewsRouter from "./recordViews";

const router: IRouter = Router();

router.use(healthRouter);
router.use(usersRouter);
router.use(rolesRouter);
router.use(tagsRouter);
router.use(recordsRouter);
router.use(reportsRouter);
router.use(ocrRouter);
router.use(notificationsRouter);
router.use(recordViewsRouter);

export default router;
