// Segments, campaigns, what people agreed to, and sending. What a signed-in browser may ask for.
import "server-only";
import type { Args } from "@climbos/cloud/client";
import sharp from "sharp";
import { cloud, CloudError } from "../cloud";
import { signedIn, type Ask, type Team } from "./shared";

// The preferences pages call preferences.* from the server, so they aren't here.
export const campaignsDirect = [
  "segments.list", "segments.get", "segments.uses", "segments.size", "segments.ofPerson", "segments.count", "segments.people", "segments.exportPiece", "segments.create", "segments.save", "segments.rename", "segments.refresh", "segments.copy", "segments.remove", "segments.addPeople", "segments.removePeople",
  "campaigns.list", "campaigns.get", "campaigns.asks", "campaigns.create", "campaigns.copy", "campaigns.remove", "campaigns.save", "campaigns.saveEmail", "campaigns.pictures", "campaigns.review", "campaigns.preview", "campaigns.test", "campaigns.leftOut",
  "campaigns.ask", "campaigns.withdraw", "campaigns.approve", "campaigns.unschedule", "campaigns.pause", "campaigns.resume", "campaigns.stop", "campaigns.results", "campaigns.people", "campaigns.links", "campaigns.after", "campaigns.exportPiece",
  "sending.get", "sending.state", "sending.addresses", "sending.addDomain", "sending.check", "sending.removeDomain", "sending.save", "sending.resume", "sending.test",
  "consent.topics", "consent.settings", "consent.save", "consent.addTopic", "consent.changeTopic", "consent.removeTopic", "consent.turnOff", "consent.log", "consent.stopList", "consent.addStops",
] as const;

export const campaignsCustom = {
  /** A picture for an email, as base64: JPG, PNG or GIF up to 2 MB. Drawn again from its pixels, so nothing else in the file is kept, such as where a photo was taken. */
  "campaigns.upload": async (a: Ask, p: { team: Team; picture: string; name: string }) => {
    const token = signedIn(a), { team } = p, raw = Buffer.from(String(p.picture), "base64");
    if (raw.length > 2_000_000) throw new CloudError("invalid", "That picture is over 2 MB. Make it smaller and try again.");
    const { data, info } = await (async () => {
      const { format } = await sharp(raw, { limitInputPixels: 40_000_000 }).metadata();
      if (!["png", "jpeg", "gif"].includes(format)) throw new Error("format");
      const image = sharp(raw, { limitInputPixels: 100_000_000, animated: format === "gif" }), small = (format === "gif" ? image : image.rotate()).resize({ width: 1200, withoutEnlargement: true });
      return await (format === "gif" ? small.gif() : format === "png" ? small.png() : small.jpeg({ quality: 85 })).toBuffer({ resolveWithObject: true });
    })().catch(() => { throw new CloudError("invalid", "Use a JPG, PNG or GIF picture."); });
    const sent = await fetch(await cloud("campaigns.pictureUrl", { token, team }), { method: "POST", headers: { "content-type": `image/${info.format}` }, body: new Uint8Array(data) });
    if (!sent.ok) throw new CloudError("server", "The picture couldn’t be saved. Try again.");
    const { storageId } = (await sent.json()) as { storageId: Args<"web", "campaigns.addPicture">["file"] };
    return await cloud("campaigns.addPicture", { token, team, file: storageId, name: String(p.name), width: info.width, height: info.pageHeight ?? info.height });
  },
};
