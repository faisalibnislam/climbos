import { internal as i } from "../convex/_generated/api";

export const crm = {
  "crmLink.connect": ["action", i.crmLink.connect], "crmLink.disconnect": ["action", i.crmLink.disconnect], "crmLink.status": ["query", i.crmLink.status], "crmLink.check": ["action", i.crmLink.check],
  "happenings.list": ["query", i.happenings.list], "consent.set": ["mutation", i.consent.set], "consent.get": ["query", i.consent.get],
  "crm.fields": ["action", i.crm.fields], "crm.list": ["action", i.crm.list], "crm.get": ["action", i.crm.get], "crm.totals": ["action", i.crm.totals], "crm.search": ["action", i.crm.search], "crm.exportPiece": ["action", i.crm.exportPiece],
  "crm.create": ["action", i.crm.create], "crm.change": ["action", i.crm.change], "crm.undo": ["action", i.crm.undo], "crm.remove": ["action", i.crm.remove], "crm.restore": ["action", i.crm.restore], "crm.erase": ["action", i.crm.erase], "crm.merge": ["action", i.crm.merge], "crm.replied": ["action", i.crm.replied],
  "crm.addField": ["action", i.crm.addField], "crm.changeField": ["action", i.crm.changeField], "crm.removeField": ["action", i.crm.removeField],
  "views.list": ["query", i.views.list], "views.save": ["mutation", i.views.save], "views.remove": ["mutation", i.views.remove],
  "crmSync.look": ["mutation", i.crmSync.look], "crmSync.stopLook": ["mutation", i.crmSync.stopLook], "crmSync.lookOf": ["query", i.crmSync.lookOf], "crmSync.duplicates": ["action", i.crmSync.duplicates], "crmSync.notSame": ["mutation", i.crmSync.notSame],
  "imports.create": ["mutation", i.imports.create], "imports.addRows": ["mutation", i.imports.addRows], "imports.suggest": ["action", i.imports.suggest], "imports.match": ["action", i.imports.match], "imports.preview": ["action", i.imports.preview], "imports.start": ["mutation", i.imports.start], "imports.control": ["mutation", i.imports.control],
  "imports.list": ["query", i.imports.list], "imports.get": ["query", i.imports.get], "imports.rows": ["query", i.imports.rows], "imports.failed": ["query", i.imports.failed], "imports.records": ["query", i.imports.records],
} as const;
