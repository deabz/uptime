import net, { type AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { sendEmail } from "../src/server/notify/providers";
import { configure } from "./helpers";

it("gives up quickly, and says why, when the mail server never answers", async () => {
  const silent = net.createServer(() => {}); // accepts the connection, then says nothing
  await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
  configure({ EMAIL_FROM: "a@example.com", SMTP_URL: `smtp://u:p@127.0.0.1:${(silent.address() as AddressInfo).port}` });
  const started = Date.now();
  await expect(sendEmail("b@example.com", { subject: "s", html: "h", text: "t" })).rejects.toThrow(/block email ports/);
  expect(Date.now() - started).toBeLessThan(13_000);
  configure({ SMTP_URL: "" });
  silent.close();
});
