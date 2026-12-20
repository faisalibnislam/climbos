// Makes a first workspace in a fresh Twenty and prints where it saved the API key for climbOS. For a local copy only.
// node apps/crm/first.mjs [http://localhost:3020] [workspace name]
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const base = process.argv[2] ?? "http://localhost:3020", name = process.argv[3] ?? "climbOS local";
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(base)) throw new Error("Only for a local Twenty.");
async function ask(query, variables, token, path = "metadata") {
  const r = await fetch(`${base}/${path}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ query, variables }) }), b = await r.json();
  if (b.errors) throw new Error(b.errors.map((e) => e.message).join("; "));
  return b.data;
}
const email = `local-${randomBytes(4).toString("hex")}@climbos.test`, password = randomBytes(18).toString("base64url");
const up = await ask(`mutation($email:String!,$password:String!){signUp(email:$email,password:$password){tokens{accessOrWorkspaceAgnosticToken{token}}}}`, { email, password });
const made = await ask(`mutation($n:String!){signUpInNewWorkspace(input:{displayName:$n}){loginToken{token} workspace{id workspaceUrls{subdomainUrl}}}}`, { n: name }, up.signUp.tokens.accessOrWorkspaceAgnosticToken.token), { loginToken, workspace } = made.signUpInNewWorkspace;
const inn = await ask(`mutation($t:String!,$o:String!){getAuthTokensFromLoginToken(loginToken:$t,origin:$o){tokens{accessOrWorkspaceAgnosticToken{token}}}}`, { t: loginToken.token, o: workspace.workspaceUrls.subdomainUrl }), token = inn.getAuthTokensFromLoginToken.tokens.accessOrWorkspaceAgnosticToken.token;
await ask(`mutation($n:String!){activateWorkspace(data:{displayName:$n}){id}}`, { n: name }, token);
const roles = await ask(`{getRoles{id label canUpdateAllSettings canBeAssignedToApiKeys}}`, {}, token);
// The admin role is only for people, so the key gets its own with the same rights.
const role = roles.getRoles.find((r) => r.canUpdateAllSettings && r.canBeAssignedToApiKeys) ?? (await ask(`mutation($r:CreateRoleInput!){createOneRole(createRoleInput:$r){id}}`, { r: { label: "climbOS", canUpdateAllSettings: true, canAccessAllTools: true, canReadAllObjectRecords: true, canUpdateAllObjectRecords: true, canSoftDeleteAllObjectRecords: true, canDestroyAllObjectRecords: true, canBeAssignedToUsers: false, canBeAssignedToAgents: false, canBeAssignedToApiKeys: true } }, token)).createOneRole;
const until = new Date(Date.now() + 10 * 365 * 86_400_000).toISOString();
const key = await ask(`mutation($i:CreateApiKeyInput!){createApiKey(input:$i){id}}`, { i: { name: "climbOS", expiresAt: until, roleId: role.id } }, token);
const made2 = await ask(`mutation($k:UUID!,$e:String!){generateApiKeyToken(apiKeyId:$k,expiresAt:$e){token}}`, { k: key.createApiKey.id, e: until }, token);
// Twenty starts with a workflow that makes a company from each new person's email address. climbOS decides that itself, and couldn't undo it. Only a signed-in person may turn it off, so this can't wait until climbOS connects.
const idOf = (what) => { const h = createHash("sha1").update(Buffer.from("8b213caca68b4ffe817a3ec994e9932d", "hex")).update(`${what}:${workspace.id}`).digest().subarray(0, 16); h[6] = (h[6] & 15) | 0x50; h[8] = (h[8] & 63) | 0x80; return h.toString("hex").replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5"); };
await ask(`mutation($i:UUID!){deactivateCoreWorkflowVersion(coreWorkflowVersionId:$i)}`, { i: idOf("coreCreateCompanyWorkflowVersion") }, token, "graphql").catch((e) => console.warn(`Turn off “Create company when adding a new person” under Workflows in Twenty yourself: ${e.message}`));
const file = fileURLToPath(new URL(".env.local", import.meta.url));
writeFileSync(file, `# A local Twenty with made-up data. Not a real account.\nCRM_URL=${base}\nCRM_KEY=${made2.generateApiKeyToken.token}\nTWENTY_EMAIL=${email}\nTWENTY_PASSWORD=${password}\n`, { mode: 0o600 });
console.log(`Workspace ${workspace.id} is ready. Its key is in ${file}`);
