import { Router, type IRouter } from "express";
import healthRouter from "./health";
import usersRouter from "./users";
import tagsRouter from "./tags";
import recordsRouter from "./records";
import reportsRouter from "./reports";

const router: IRouter = Router();

router.use(healthRouter);
router.use(usersRouter);
router.use(tagsRouter);
router.use(recordsRouter);
router.use(reportsRouter);

export default router;
