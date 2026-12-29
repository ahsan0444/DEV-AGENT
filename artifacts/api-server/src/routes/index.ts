import { Router, type IRouter } from "express";
import healthRouter from "./health";
import entriesRouter from "./entries";
import integrationsRouter from "./integrations";
import settingsRouter, { loadSprintConfig } from "./settings";
import analyticsRouter from "./analytics";
import spunmeterRouter from "./spunmeter";
import sprintRouter from "./sprint";

const router: IRouter = Router();

router.use(healthRouter);
router.use(async (_req, _res, next) => { await loadSprintConfig(); next(); });
router.use("/entries", entriesRouter);
router.use("/integrations", integrationsRouter);
router.use("/settings", settingsRouter);
router.use("/analytics", analyticsRouter);
router.use("/spunmeter", spunmeterRouter);
router.use("/sprint", sprintRouter);

export default router;
