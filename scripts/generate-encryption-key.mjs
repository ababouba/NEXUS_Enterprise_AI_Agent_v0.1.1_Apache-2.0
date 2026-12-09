// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from "node:crypto";

console.log("NEXUS_ENCRYPTION_KEY=" + randomBytes(32).toString("hex"));
console.log("Store this value in your secret manager or .env file. Never commit it.");
