import { describe, expect, it } from "vitest";
import { isPushServiceEndpoint } from "./push-endpoints";

describe("isPushServiceEndpoint", () => {
  it("accepts the browsers' push services", () => {
    for (const e of [
      "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://updates.push.services.mozilla.com/wpush/v2/gAAA",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
      "https://web.push.apple.com/QGuQyavXutnMH",
    ]) {
      expect(isPushServiceEndpoint(e), e).toBe(true);
    }
  });

  it("refuses anything else", () => {
    for (const e of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evilpush.services.mozilla.com.example/x",
      "https://notify.windows.com.evil.example/",
      "https://fcm.googleapis.com:8443/x",
      "https://user@web.push.apple.com/x",
      "https://169.254.169.254/latest/meta-data",
      "https://localhost/push",
      "not a url",
    ]) {
      expect(isPushServiceEndpoint(e), e).toBe(false);
    }
  });
});
