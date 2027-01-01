import { randomBytes } from "node:crypto";
import * as webpush from "web-push";

const vapid = webpush.generateVAPIDKeys();
console.log(`APP_SECRET=${randomBytes(32).toString("base64url")}\nVAPID_PUBLIC_KEY=${vapid.publicKey}\nVAPID_PRIVATE_KEY=${vapid.privateKey}`);
