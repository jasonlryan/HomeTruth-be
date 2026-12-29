// Test child process only. Keep HTTP upload, PDF extraction, authentication and SQL real.
if (
  !/^kan64_[a-z0-9_]+$/.test(process.env.DB_NAME) ||
  process.env.DB_HOST !== "127.0.0.1" ||
  process.env.APP_ENV !== "test"
)
  throw Error("Isolated fixture required");
require("../services/userDocumentAnalysisService").analyzeDocument =
  async () => ({
    doc_type: "survey",
    category: "surveys_reports",
    status: "ready",
    tags: [],
    ai_analysis: {},
  });
require("../services/userDocumentVectorService").storeDocumentChunks =
  async () => ({ vectorIds: [], complete: false });
