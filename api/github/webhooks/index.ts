import { createNodeMiddleware, createProbot } from "probot";

import app from "../../../app.ts";

export default await createNodeMiddleware(app, {
  probot: createProbot(),
  webhooksPath: "/api/github/webhooks",
});
