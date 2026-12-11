import app from "./app";
import { logger } from "./lib/logger";
import { bootstrap } from "./bootstrap";
import { startSourceAttachmentCleanup } from "./lib/sourceAttachmentStorage";
import { startOcrJobWorker } from "./lib/ocrJobWorker";
import { startBulkTagJobWorker } from "./lib/bulkTagJobWorker";
import { startDocumentCleanup } from "./lib/document-cleanup";
import { startWorkReminderWorker } from "./lib/work-reminders";
import { startFieldExtractionWorker } from "./lib/fieldExtractionWorker";
import { startDocumentAnalysisWorker } from "./lib/documentAnalysisWorker";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

bootstrap()
  .then(() => {
    startSourceAttachmentCleanup();
    startDocumentCleanup();
    startOcrJobWorker();
    startFieldExtractionWorker();
    startDocumentAnalysisWorker();
    startBulkTagJobWorker();
    startWorkReminderWorker();
    app.listen(port, (err) => {
      if (err) {
        logger.error({ err }, "Error listening on port");
        process.exit(1);
      }
      logger.info({ port }, "Server listening");
    });
  })
  .catch((err) => {
    logger.error({ err }, "Bootstrap failed — server will not start");
    process.exit(1);
  });
