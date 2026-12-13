import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "kurosns", "index.html"), "utf8");


test("community role API preserves the camelCase displayName field", () => {
  assert.ok(html.includes("displayName:role.displayName??role.display_name??null"));
});

test("community member role IDs resolve to the server role definition", () => {
  assert.match(html, /function resolveCommunityRole\(member,communityId=C\.cid\)/);
  assert.match(html, /String\(role\.id\)===String\(roleId\)/);
  assert.match(html, /function hydrateCommunityMembers\(members,communityId\)/);
});

test("community messages render the role badge beside the author's name", () => {
  assert.match(html, /communityRoleBadge:communityRoleBadgeData\(sender\|\|message\)/);
  const renderer = html.slice(html.indexOf("function msgEl(m,ch){"), html.indexOf("const communityMessageSeenIds"));
  assert.match(renderer, /if\(m\.communityRoleBadge\)appendCommunityRoleBadge\(nm,m\.communityRoleBadge,'community-role-badge'\)/);
  assert.ok(renderer.indexOf("community-role-badge") < renderer.indexOf("formatMessageDateTime(m.ts)"));
});

test("community member list shows the same custom role badge and configured color", () => {
  assert.match(html, /appendCommunityRoleBadge\(b,roleBadge,'rtag community-role-tag'\)/);
  assert.match(html, /communityRoleCache\.set\(key,roles\)/);
  assert.match(html, /community-role-tag\{background:color-mix/);
});

test("community role changes refresh members only when a role event arrives", () => {
  assert.match(html, /event\.type==='community_message'\)\{\s*appendRealtimeCommunityMessage\(event\)/);
  assert.match(html, /\['member_role_changed','role_updated','role_deleted','role_created','owner_transferred','member_removed','member_banned','member_left','member_joined','member_added'\]\.includes\(systemType\)/);
  assert.match(html, /loadMembers\(\{silent:true\}\)/);
  assert.match(html, /communityMessagesCache=communityMessagesCache\.map\(normalizeCommunityMessage\)/);
  assert.match(html, /message\.communityRoleBadge&&message\.communityRoleBadge\.color/);
});

test("role colors are validated before being applied to badges", () => {
  assert.match(html, /\^#\[0-9a-f\]\{6\}\$/i);
  assert.match(html, /badge\.style\.setProperty\('--community-role-color',data\.color\)/);
});

test("community admins can assign ordinary and custom roles but do not see forbidden admin assignments", () => {
  const settingsStart = html.indexOf("const isOwner=c.role==='owner',canManageRoles");
  const memberEditorStart = html.indexOf("async function renderMembers()", settingsStart);
  const memberEditorEnd = html.indexOf("function renderInvites()", memberEditorStart);
  const editor = html.slice(memberEditorStart, memberEditorEnd);
  assert.ok(settingsStart >= 0 && memberEditorStart > settingsStart && memberEditorEnd > memberEditorStart);
  assert.match(html, /canManageRoles=isOwner\|\|c\.role==='admin'/);
  assert.match(editor, /const actorIsAdmin=c\.role==='admin'/);
  assert.match(editor, /role\.name!=='owner'&&\(!actorIsAdmin\|\|role\.name!=='admin'\)/);
  assert.match(editor, /const targetIsAdmin=member\.role==='admin'\|\|!!\(currentRole&&currentRole\.name==='admin'\)/);
  assert.match(editor, /const canAssignRole=canManageRoles&&String\(member\.id\)!==String\(ME\.id\)&&member\.role!=='owner'&&!\(actorIsAdmin&&targetIsAdmin\)/);
  assert.match(editor, /await API\.setRole\(c\.id,member\.id,select\.value\)/);
});

test("owners can rename built-in role labels while stable role IDs and permission keys remain unchanged", () => {
  const settingsStart = html.indexOf("async function renderRoles()");
  const settingsEnd = html.indexOf("function renderInvites()", settingsStart);
  const editor = html.slice(settingsStart, settingsEnd);
  assert.ok(settingsStart >= 0 && settingsEnd > settingsStart);
  assert.match(editor, /const ownerRole=role\.name==='owner',name=inp\(role\.displayName\|\|roleLabel\(role\),24,'ロール名'\)/);
  assert.doesNotMatch(editor, /name\.disabled=role\.isBuiltIn/);
  assert.match(editor, /const patch=\{displayName:nextName\}/);
  assert.match(editor, /if\(!role\.isBuiltIn\)patch\.name=nextName/);
  assert.match(editor, /if\(ownerRole\)editor\.appendChild\(h\('div','community-settings-note'/);
  assert.match(html, /const label=\(role&&role\.displayName\)\|\|RL\[rawName\]\|\|String\(rawName\)/);
});
