import { createApplication } from "../services/auth.js";
import { sqlite } from "./client.js";

const name = process.argv[2] ?? "dev-app";
const email = process.argv[3] ?? "dev@localhost";

try {
  const { applicationId, apiKeyPlaintext } = await createApplication(name, email);
  console.log("Application ID:", applicationId);
  console.log("API Key:", apiKeyPlaintext);
} finally {
  sqlite.close();
}
