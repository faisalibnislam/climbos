// The functions the web server and the runners may call over /rpc. Nothing else is reachable from outside.
import { internal as i } from "./convex/_generated/api";
import { crm } from "./lists/crm";
import { forms } from "./lists/forms";
import { campaigns } from "./lists/campaigns";
import { automations } from "./lists/automations";
import { traffic } from "./lists/traffic";
import { partners } from "./lists/partners";
import { home } from "./lists/home";

export const web = {
  ...crm, ...forms, ...campaigns, ...automations, ...traffic, ...partners, ...home,
  "auth.start": ["mutation", i.auth.start], "auth.enter": ["action", i.auth.enter], "auth.choose": ["action", i.auth.choose], "auth.changePassword": ["action", i.auth.changePassword], "auth.beginTotp": ["mutation", i.auth.beginTotp],
  "auth.confirmTotp": ["mutation", i.auth.confirmTotp], "auth.checkSecond": ["mutation", i.auth.checkSecond], "auth.renewRecovery": ["mutation", i.auth.renewRecovery],
  "auth.me": ["query", i.auth.me], "auth.seen": ["mutation", i.auth.seen], "auth.signOut": ["mutation", i.auth.signOut], "auth.sessions": ["query", i.auth.sessions],
  "auth.endSession": ["mutation", i.auth.endSession], "auth.rename": ["mutation", i.auth.rename], "auth.chooseTeam": ["mutation", i.auth.chooseTeam], "auth.deleteAccount": ["mutation", i.auth.deleteAccount],
  "teams.create": ["mutation", i.teams.create], "teams.get": ["query", i.teams.get], "teams.rename": ["mutation", i.teams.rename], "teams.setDefaults": ["mutation", i.teams.setDefaults],
  "teams.invite": ["mutation", i.teams.invite], "teams.cancelInvite": ["mutation", i.teams.cancelInvite], "teams.answerInvite": ["mutation", i.teams.answerInvite],
  "teams.setRole": ["mutation", i.teams.setRole], "teams.remove": ["mutation", i.teams.remove], "teams.handOver": ["mutation", i.teams.handOver], "teams.destroy": ["mutation", i.teams.destroy],
  "teams.setCustomKey": ["mutation", i.teams.setCustomKey], "teams.setBranding": ["mutation", i.teams.setBranding], "teams.logoUploadUrl": ["mutation", i.teams.logoUploadUrl], "teams.setLogo": ["mutation", i.teams.setLogo],
  "teams.setDomain": ["mutation", i.teams.setDomain], "teams.markDomain": ["mutation", i.teams.markDomain], "teams.history": ["query", i.teams.history],
  "credits.history": ["query", i.credits.history], "credits.balance": ["query", i.credits.balance], "credits.checkout": ["action", i.credits.checkout],
  "runs.list": ["query", i.runs.list], "runs.get": ["query", i.runs.get], "runs.image": ["query", i.runs.image], "runs.create": ["mutation", i.runs.create], "runs.control": ["mutation", i.runs.control],
  "runs.remove": ["mutation", i.runs.remove], "runs.take": ["mutation", i.runs.take], "runs.beat": ["mutation", i.runs.beat], "runs.letGo": ["mutation", i.runs.letGo], "runs.picture": ["query", i.runs.picture],
  "runs.save": ["mutation", i.runs.save], "runs.uploadUrl": ["mutation", i.runs.uploadUrl], "runs.addImage": ["mutation", i.runs.addImage],
  "runs.pair": ["query", i.runs.pair], "runs.file": ["mutation", i.runs.file], "runs.sets": ["query", i.runs.sets], "runs.saveSet": ["mutation", i.runs.saveSet],
  "signIns.list": ["query", i.signIns.list], "signIns.save": ["mutation", i.signIns.save], "signIns.remove": ["mutation", i.signIns.remove],
  "shares.create": ["mutation", i.shares.create], "shares.remove": ["mutation", i.shares.remove], "shares.of": ["query", i.shares.of], "shares.view": ["query", i.shares.view],
  "shares.image": ["query", i.shares.image], "shares.brand": ["query", i.shares.brand], "shares.host": ["query", i.shares.host],
  "keys.create": ["mutation", i.keys.create], "keys.remove": ["mutation", i.keys.remove], "keys.list": ["query", i.keys.list], "keys.touch": ["mutation", i.keys.touch], "keys.whoami": ["query", i.keys.whoami],
  "keys.register": ["mutation", i.keys.register], "keys.client": ["query", i.keys.client], "keys.approve": ["mutation", i.keys.approve], "keys.exchange": ["mutation", i.keys.exchange], "keys.disconnect": ["mutation", i.keys.disconnect],
  "hooks.add": ["mutation", i.hooks.add], "hooks.remove": ["mutation", i.hooks.remove], "hooks.list": ["query", i.hooks.list],
  "models.current": ["query", i.models.current], "models.ofTeam": ["query", i.models.ofTeam], "models.get": ["query", i.models.get], "models.set": ["mutation", i.models.set], "models.account": ["query", i.models.account], "models.setKey": ["mutation", i.models.setKey], "models.removeKey": ["mutation", i.models.removeKey], "models.setMonthLimit": ["mutation", i.models.setMonthLimit], "models.setForTeam": ["mutation", i.models.setForTeam],
  "topUp.set": ["action", i.topUp.set], "topUp.stop": ["mutation", i.topUp.stop], "topUp.again": ["mutation", i.topUp.again],
  "folders.list": ["query", i.folders.list], "folders.save": ["mutation", i.folders.save], "folders.remove": ["mutation", i.folders.remove], "folders.sendReport": ["mutation", i.folders.sendReport],
  "folders.mailing": ["query", i.folders.mailing], "folders.stopMail": ["mutation", i.folders.stopMail],
  "schedules.list": ["query", i.schedules.list], "schedules.create": ["mutation", i.schedules.create], "schedules.change": ["mutation", i.schedules.change], "schedules.remove": ["mutation", i.schedules.remove], "schedules.updated": ["mutation", i.schedules.updated],
  "afterwards.questions": ["query", i.afterwards.questions], "afterwards.answered": ["mutation", i.afterwards.answered], "afterwards.text": ["query", i.afterwards.text], "afterwards.keep": ["mutation", i.afterwards.keep], "afterwards.languages": ["query", i.afterwards.languages],
  "emails.create": ["mutation", i.emails.create], "emails.lists": ["query", i.emails.lists], "emails.available": ["query", i.emails.available], "emails.get": ["query", i.emails.get], "emails.rows": ["query", i.emails.rows], "emails.control": ["mutation", i.emails.control], "emails.remove": ["mutation", i.emails.remove],
  "growth.list": ["query", i.growth.list], "growth.suggest": ["mutation", i.growth.suggest], "growth.decide": ["mutation", i.growth.decide], "growth.measuring": ["mutation", i.growth.measuring], "growth.facts": ["action", i.growthPlan.facts], "growth.propose": ["action", i.growthPlan.propose], "growth.make": ["action", i.growthPlan.make],
  "standing.list": ["query", i.standing.list], "standing.create": ["mutation", i.standing.create], "standing.change": ["mutation", i.standing.change], "standing.remove": ["mutation", i.standing.remove], "standing.load": ["mutation", i.standing.load], "standing.keep": ["mutation", i.standing.keep],
  "problems.list": ["query", i.problems.list], "problems.mark": ["mutation", i.problems.mark],
  "fixes.connect": ["action", i.fixes.connect], "fixes.disconnect": ["mutation", i.fixes.disconnect], "fixes.of": ["query", i.fixes.of], "fixes.send": ["action", i.fixes.send],
  "admin.allowFixes": ["mutation", i.admin.allowFixes], "admin.payFor": ["mutation", i.admin.payFor],
  "admin.overview": ["query", i.admin.overview], "admin.search": ["query", i.admin.search], "admin.allowCustomKey": ["mutation", i.admin.allowCustomKey],
  "admin.grant": ["mutation", i.admin.grant], "admin.suspend": ["mutation", i.admin.suspend], "admin.resetSecond": ["mutation", i.admin.resetSecond],
} as const;

export const runner = {
  "runs.claim": ["mutation", i.runs.claim], "runs.beat": ["mutation", i.runs.beat], "runs.letGo": ["mutation", i.runs.letGo], "runs.picture": ["query", i.runs.picture], "runs.save": ["mutation", i.runs.save],
  "runs.uploadUrl": ["mutation", i.runs.uploadUrl], "runs.addImage": ["mutation", i.runs.addImage],
  "emails.claim": ["mutation", i.emails.claim], "emails.save": ["mutation", i.emails.save],
  "credits.reserve": ["mutation", i.credits.reserve], "credits.settle": ["mutation", i.credits.settle],
} as const;

export type Web = typeof web;
export type Runner = typeof runner;
