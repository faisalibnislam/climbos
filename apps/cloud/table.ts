// The functions the web server and the runners may call over /rpc. Nothing else is reachable from outside.
import { internal as i } from "./convex/_generated/api";

export const web = {
  "auth.start": ["mutation", i.auth.start], "auth.enter": ["action", i.auth.enter], "auth.google": ["mutation", i.auth.google], "auth.choose": ["action", i.auth.choose], "auth.changePassword": ["action", i.auth.changePassword], "auth.beginTotp": ["mutation", i.auth.beginTotp],
  "auth.confirmTotp": ["mutation", i.auth.confirmTotp], "auth.checkSecond": ["mutation", i.auth.checkSecond], "auth.renewRecovery": ["mutation", i.auth.renewRecovery],
  "auth.me": ["query", i.auth.me], "auth.seen": ["mutation", i.auth.seen], "auth.signOut": ["mutation", i.auth.signOut], "auth.sessions": ["query", i.auth.sessions],
  "auth.endSession": ["mutation", i.auth.endSession], "auth.rename": ["mutation", i.auth.rename], "auth.chooseTeam": ["mutation", i.auth.chooseTeam], "auth.deleteAccount": ["mutation", i.auth.deleteAccount],
  "teams.create": ["mutation", i.teams.create], "teams.get": ["query", i.teams.get], "teams.rename": ["mutation", i.teams.rename], "teams.setDefaults": ["mutation", i.teams.setDefaults],
  "teams.invite": ["mutation", i.teams.invite], "teams.cancelInvite": ["mutation", i.teams.cancelInvite], "teams.answerInvite": ["mutation", i.teams.answerInvite],
  "teams.setRole": ["mutation", i.teams.setRole], "teams.remove": ["mutation", i.teams.remove], "teams.handOver": ["mutation", i.teams.handOver], "teams.destroy": ["mutation", i.teams.destroy],
  "teams.setCustomKey": ["mutation", i.teams.setCustomKey], "teams.setBranding": ["mutation", i.teams.setBranding], "teams.logoUploadUrl": ["mutation", i.teams.logoUploadUrl], "teams.setLogo": ["mutation", i.teams.setLogo],
  "teams.setDomain": ["mutation", i.teams.setDomain], "teams.markDomain": ["mutation", i.teams.markDomain], "teams.history": ["query", i.teams.history],
  "credits.history": ["query", i.credits.history], "credits.balance": ["query", i.credits.balance], "credits.checkout": ["action", i.credits.checkout], "spending.list": ["query", i.spending.list], "spending.steps": ["query", i.spending.steps],
  "runs.list": ["query", i.runs.list], "runs.get": ["query", i.runs.get], "runs.image": ["query", i.runs.image], "runs.create": ["mutation", i.runs.create], "runs.control": ["mutation", i.runs.control],
  "runs.remove": ["mutation", i.runs.remove], "runs.take": ["mutation", i.runs.take], "runs.beat": ["mutation", i.runs.beat], "runs.letGo": ["mutation", i.runs.letGo], "runs.picture": ["query", i.runs.picture],
  "runs.save": ["mutation", i.runs.save], "runs.uploadUrl": ["mutation", i.runs.uploadUrl], "runs.addImage": ["mutation", i.runs.addImage],
  "runs.pair": ["query", i.runs.pair], "runs.file": ["mutation", i.runs.file], "runs.sets": ["query", i.runs.sets], "runs.saveSet": ["mutation", i.runs.saveSet],
  "signIns.list": ["query", i.signIns.list], "signIns.save": ["mutation", i.signIns.save], "signIns.remove": ["mutation", i.signIns.remove],
  "shares.create": ["mutation", i.shares.create], "shares.remove": ["mutation", i.shares.remove], "shares.of": ["query", i.shares.of], "shares.view": ["query", i.shares.view], "shares.part": ["query", i.shares.part],
  "shares.image": ["query", i.shares.image], "shares.brand": ["query", i.shares.brand], "shares.host": ["query", i.shares.host],
  "keys.create": ["mutation", i.keys.create], "keys.remove": ["mutation", i.keys.remove], "keys.list": ["query", i.keys.list], "keys.touch": ["mutation", i.keys.touch], "keys.whoami": ["query", i.keys.whoami],
  "keys.register": ["mutation", i.keys.register], "keys.client": ["query", i.keys.client], "keys.approve": ["mutation", i.keys.approve], "keys.exchange": ["mutation", i.keys.exchange], "keys.disconnect": ["mutation", i.keys.disconnect],
  "hooks.add": ["mutation", i.hooks.add], "hooks.remove": ["mutation", i.hooks.remove], "hooks.list": ["query", i.hooks.list],
  "models.current": ["query", i.models.current], "models.ofTeam": ["query", i.models.ofTeam], "models.get": ["query", i.models.get], "models.set": ["mutation", i.models.set], "models.account": ["query", i.models.account], "models.setKey": ["mutation", i.models.setKey], "models.removeKey": ["mutation", i.models.removeKey], "models.setMonthLimit": ["mutation", i.models.setMonthLimit], "models.setLiveView": ["mutation", i.models.setLiveView], "models.setForTeam": ["mutation", i.models.setForTeam],
  "topUp.set": ["action", i.topUp.set], "topUp.stop": ["mutation", i.topUp.stop], "topUp.again": ["mutation", i.topUp.again],
  "folders.list": ["query", i.folders.list], "folders.save": ["mutation", i.folders.save], "folders.remove": ["mutation", i.folders.remove], "folders.sendReport": ["mutation", i.folders.sendReport],
  "folders.mailing": ["query", i.folders.mailing], "folders.stopMail": ["mutation", i.folders.stopMail],
  "projects.list": ["query", i.projects.list], "projects.tests": ["query", i.projects.tests], "projects.set": ["mutation", i.projects.set], "projects.reorder": ["mutation", i.projects.reorder], "projects.remove": ["mutation", i.projects.remove],
  "search.candidates": ["query", i.search.candidates],
  "studies.get": ["query", i.studies.get], "studies.ofHost": ["query", i.studies.ofHost], "studies.create": ["mutation", i.studies.create], "studies.setWeight": ["mutation", i.studies.setWeight],
  "studies.claimMatching": ["mutation", i.studies.claimMatching], "studies.saveMatching": ["mutation", i.studies.saveMatching], "studies.releaseMatching": ["mutation", i.studies.releaseMatching], "projects.setAudiences": ["mutation", i.projects.setAudiences],
  "shares.createStudy": ["mutation", i.shares.createStudy], "shares.removeStudy": ["mutation", i.shares.removeStudy], "shares.ofStudy": ["query", i.shares.ofStudy],
  "schedules.list": ["query", i.schedules.list], "schedules.create": ["mutation", i.schedules.create], "schedules.change": ["mutation", i.schedules.change], "schedules.remove": ["mutation", i.schedules.remove], "schedules.updated": ["mutation", i.schedules.updated],
  "afterwards.questions": ["query", i.afterwards.questions], "afterwards.answered": ["mutation", i.afterwards.answered], "afterwards.answeredMany": ["mutation", i.afterwards.answeredMany], "afterwards.holdRound": ["mutation", i.afterwards.holdRound], "afterwards.releaseRound": ["mutation", i.afterwards.releaseRound], "afterwards.text": ["query", i.afterwards.text], "afterwards.keep": ["mutation", i.afterwards.keep], "afterwards.languages": ["query", i.afterwards.languages],
  "problems.list": ["query", i.problems.list], "problems.mark": ["mutation", i.problems.mark], "problems.assign": ["mutation", i.problems.assign],
  "fixes.connect": ["action", i.fixes.connect], "fixes.disconnect": ["mutation", i.fixes.disconnect], "fixes.of": ["query", i.fixes.of], "fixes.send": ["action", i.fixes.send],
  "admin.allowFixes": ["mutation", i.admin.allowFixes], "admin.payFor": ["mutation", i.admin.payFor],
  "admin.overview": ["query", i.admin.overview], "admin.search": ["query", i.admin.search], "admin.allowCustomKey": ["mutation", i.admin.allowCustomKey],
  "admin.grant": ["mutation", i.admin.grant], "chats.list": ["query", i.chats.list], "chats.get": ["query", i.chats.get], "chats.save": ["mutation", i.chats.save], "chats.remove": ["mutation", i.chats.remove], "admin.invite": ["mutation", i.admin.invite], "admin.invites": ["query", i.admin.invites], "admin.teams": ["query", i.admin.teams], "admin.resendInvite": ["mutation", i.admin.resendInvite], "admin.cancelInvite": ["mutation", i.admin.cancelInvite], "admin.suspend": ["mutation", i.admin.suspend], "admin.resetSecond": ["mutation", i.admin.resetSecond],
  "admin.deleteTeam": ["mutation", i.admin.deleteTeam], "pictures.uploadUrl": ["mutation", i.pictures.uploadUrl], "pictures.set": ["mutation", i.pictures.set], "pictures.file": ["query", i.pictures.file], "pictures.teamUploadUrl": ["mutation", i.pictures.teamUploadUrl], "pictures.setTeam": ["mutation", i.pictures.setTeam],
  "comments.of": ["query", i.comments.of], "comments.start": ["mutation", i.comments.start], "comments.reply": ["mutation", i.comments.reply], "comments.edit": ["mutation", i.comments.edit], "comments.remove": ["mutation", i.comments.remove],
  "insights.site": ["query", i.insights.site], "insights.addNote": ["mutation", i.insights.addNote], "insights.removeNote": ["mutation", i.insights.removeNote], "digest.of": ["query", i.digest.of], "digest.set": ["mutation", i.digest.set],
  "comments.resolve": ["mutation", i.comments.resolve], "comments.assign": ["mutation", i.comments.assign], "comments.inbox": ["query", i.comments.inbox], "comments.read": ["mutation", i.comments.read],
  "checks.history": ["query", i.checks.history], "shares.setParts": ["mutation", i.shares.setParts],
  "portals.of": ["query", i.portals.of], "portals.create": ["mutation", i.portals.create], "portals.revoke": ["mutation", i.portals.revoke], "portals.view": ["query", i.portals.view],
  "savedSearches.list": ["query", i.savedSearches.list], "savedSearches.save": ["mutation", i.savedSearches.save], "savedSearches.change": ["mutation", i.savedSearches.change], "savedSearches.remove": ["mutation", i.savedSearches.remove], "savedSearches.results": ["query", i.savedSearches.results],
  "channels.list": ["query", i.channels.list], "channels.add": ["mutation", i.channels.add], "channels.change": ["mutation", i.channels.change], "channels.remove": ["mutation", i.channels.remove], "channels.test": ["mutation", i.channels.test],
} as const;

export const runner = {
  "runs.claim": ["mutation", i.runs.claim], "runs.beat": ["mutation", i.runs.beat], "runs.letGo": ["mutation", i.runs.letGo], "runs.picture": ["query", i.runs.picture], "runs.save": ["mutation", i.runs.save],
  "runs.uploadUrl": ["mutation", i.runs.uploadUrl], "runs.addImage": ["mutation", i.runs.addImage],
  "credits.reserve": ["mutation", i.credits.reserve], "credits.settle": ["mutation", i.credits.settle],
} as const;

export type Web = typeof web;
export type Runner = typeof runner;
