import { Router, type IRouter } from "express";
import healthRouter from "./health";
import entriesRouter from "./entries";
import integrationsRouter from "./integrations";
import settingsRouter from "./settings";
import analyticsRouter from "./analytics";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/entries", entriesRouter);
router.use("/integrations", integrationsRouter);
router.use("/settings", settingsRouter);
router.use("/analytics", analyticsRouter);

export default router;
