import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { encryptJson } from "../src/server/crypto";
import { closeDb } from "../src/server/db";
import * as http from "../src/server/engine/http";
import { sendToChannel } from "../src/server/notify/providers";
import { configure, signUp, wipe } from "./helpers";

const url = "https://discord.com/api/webhooks/1/abc", id = "123456789012345678";
beforeEach(async () => { configure({ APP_URL: "http://localhost:3000" }); await wipe(); });
afterAll(async () => { vi.restoreAllMocks(); await closeDb(); });

it("mentions only the chosen user, and uses the site's picture", async () => {
  const send = vi.spyOn(http, "safeRequest").mockResolvedValue({ status: 200, body: '{"id":"9"}', headers: {} } as never);
  const alert = { kind: "down" as const, monitorName: "@everyone <@999999999999999999>", target: "https://a.example", at: new Date().toISOString() };
  configure({ APP_URL: "https://status.example" });
  await sendToChannel({ type: "discord", configEnc: encryptJson({ url, mentionId: id }) }, alert, "d", "UTC");
  expect(JSON.parse(send.mock.calls[0][1].body!)).toMatchObject({ content: `<@${id}>`, allowed_mentions: { parse: [], users: [id] }, avatar_url: "https://status.example/avatar.png" });
  await sendToChannel({ type: "discord", configEnc: encryptJson({ url }) }, alert, "d", "UTC");
  const plain = JSON.parse(send.mock.calls[1][1].body!);
  expect(plain.content).toBeUndefined();
  expect(plain.allowed_mentions).toEqual({ parse: [], users: [] });
});
it("sets, changes and clears the mention without losing the webhook", async () => {
  const { call } = await signUp();
  const ch = (await call("POST", "/channels", { type: "discord", name: "D", config: { url, mentionId: "" } })).data;
  expect(ch.mentionId).toBe("");
  expect((await call("PATCH", `/channels/${ch.id}`, { mentionId: id })).data.mentionId).toBe(id);
  expect((await call("PATCH", `/channels/${ch.id}`, { enabled: false })).data.mentionId).toBe(id);
  expect((await call("PATCH", `/channels/${ch.id}`, { mentionId: "@everyone" })).status).toBe(422);
  expect((await call("PATCH", `/channels/${ch.id}`, { mentionId: "" })).data).toMatchObject({ mentionId: "", label: "Webhook …/abc" });
  const email = (await call("GET", "/channels")).data[0];
  expect((await call("PATCH", `/channels/${email.id}`, { mentionId: id })).status).toBe(422);
});
