import test from "node:test";
import assert from "node:assert/strict";
import { handleKuroD1StoreStudioAction } from "../kuro-store-studio-d1.js";

const OWNER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TARGET = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DRAFT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ITEM = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function mockDb(handlers = {}) {
  const calls = [];
  function statement(sql, values = []) {
    const call = { sql, values };
    return {
      async first() {
        calls.push({ ...call, method: "first" });
        return handlers.first ? await handlers.first(sql, values, calls) : null;
      },
      async all() {
        calls.push({ ...call, method: "all" });
        return handlers.all ? await handlers.all(sql, values, calls) : { results: [] };
      },
      async run() {
        calls.push({ ...call, method: "run" });
        return handlers.run ? await handlers.run(sql, values, calls) : { meta: { changes: 1 } };
      }
    };
  }
  return {
    calls,
    prepare(sql) {
      return {
        bind(...values) { return statement(sql, values); },
        first() { return statement(sql).first(); },
        all() { return statement(sql).all(); },
        run() { return statement(sql).run(); }
      };
    }
  };
}

function member(role = "owner") {
  return { user_id: OWNER, role, is_active: 1, created_at: "2026-11-30T00:00:00.000Z", updated_at: "2026-11-30T00:00:00.000Z" };
}

test("Shop Studio draft reads are scoped to the authenticated owner and parse design JSON", async () => {
  const db = mockDb({
    first: async sql => /kuro_store_studio_members/.test(sql) ? member() : null,
    all: async (sql, values) => /FROM kuro_store_design_drafts/.test(sql)
      ? { results: [{ id: DRAFT, created_by: OWNER, draft_name: "test", category: "background", design_data: "{\"color1\":\"#123456\"}", created_at: "a", updated_at: "b" }] }
      : { results: [] }
  });
  const result = await handleKuroD1StoreStudioAction("studio_list_drafts", {}, db, { id: OWNER });
  assert.equal(result.drafts.length, 1);
  assert.deepEqual(result.drafts[0].design_data, { color1: "#123456" });
  const query = db.calls.find(call => /FROM kuro_store_design_drafts/.test(call.sql));
  assert.deepEqual(query.values, [OWNER]);
  assert.match(query.sql, /WHERE created_by=\?/);
});

test("Shop Studio draft updates cannot change another user's draft", async () => {
  const writes = [];
  const db = mockDb({
    first: async sql => {
      if (/kuro_store_studio_members/.test(sql)) return member();
      if (/SELECT id,draft_name,category,design_data/.test(sql)) return null;
      return null;
    },
    run: async (sql, values) => { writes.push({ sql, values }); return { meta: { changes: 0 } }; }
  });
  await assert.rejects(
    handleKuroD1StoreStudioAction("studio_save_draft", {
      draftId: DRAFT, category: "frame", draftName: "attempt",
      designData: { style: "neon" }
    }, db, { id: OWNER }),
    error => error.status === 404
  );
  const update = writes.find(row => /UPDATE kuro_store_design_drafts/.test(row.sql));
  assert.ok(update);
  assert.deepEqual(update.values.slice(-2), [DRAFT, OWNER]);
});

test("Shop Studio allows an owner to add an editor and stores the member in D1", async () => {
  const writes = [];
  const db = mockDb({
    first: async (sql, values) => {
      if (/kuro_store_studio_members/.test(sql) && /is_active=1/.test(sql)) return member();
      if (/FROM profiles/.test(sql)) return { id: TARGET, username: "target", display_name: "Target", kuro_id: "KURO-ABC123" };
      if (/FROM account_suspensions/.test(sql)) return null;
      if (/SELECT user_id,role,is_active,created_at,updated_at FROM kuro_store_studio_members/.test(sql)) {
        return { user_id: TARGET, role: "editor", is_active: 1, created_at: "now", updated_at: "now" };
      }
      return null;
    },
    run: async (sql, values) => { writes.push({ sql, values }); return { meta: { changes: 1 } }; }
  });
  const result = await handleKuroD1StoreStudioAction("studio_set_member", {
    kuroId: "kuro-abc123", role: "editor", isActive: true
  }, db, { id: OWNER });
  assert.equal(result.result.ok, true);
  assert.equal(result.profile.id, TARGET);
  assert.equal(result.member.role, "editor");
  assert.ok(writes.some(row => /INSERT INTO kuro_store_studio_members/.test(row.sql)));
  assert.ok(writes.some(row => /EXISTS \(SELECT 1 FROM kuro_store_studio_members WHERE user_id=\? AND role='owner' AND is_active=1\)/.test(row.sql)));
});

test("Shop Studio cannot demote or deactivate the last active owner", async () => {
  const db = mockDb({
    first: async (sql, values) => {
      if (/kuro_store_studio_members/.test(sql) && /is_active=1/.test(sql)) return member();
      if (/FROM profiles/.test(sql)) return { id: TARGET, username: "target", display_name: "Target", kuro_id: "KURO-ABC123" };
      if (/FROM account_suspensions/.test(sql)) return null;
      if (/SELECT role,is_active FROM kuro_store_studio_members/.test(sql) && values?.[0] === OWNER) return { role: "owner", is_active: 1 };
      if (/SELECT role,is_active FROM kuro_store_studio_members/.test(sql) && values?.[0] === TARGET) return { role: "owner", is_active: 1 };
      if (/SELECT COUNT\(\*\) AS count FROM kuro_store_studio_members/.test(sql)) return { count: 1 };
      return null;
    },
    run: async sql => /INSERT INTO kuro_store_studio_members/.test(sql) ? { meta: { changes: 0 } } : { meta: { changes: 1 } }
  });
  await assert.rejects(
    handleKuroD1StoreStudioAction("studio_set_member", {
      kuroId: "KURO-ABC123", role: "editor", isActive: false
    }, db, { id: OWNER }),
    error => error.status === 409 && /最後のowner/.test(error.message)
  );
});

test("Shop Studio membership assignment does not use the D1 suspension projection", async () => {
  const db = mockDb({
    first: async sql => {
      if (/kuro_store_studio_members/.test(sql) && /is_active=1/.test(sql)) return member();
      if (/SELECT user_id,role,is_active,created_at,updated_at FROM kuro_store_studio_members/.test(sql)) {
        return { ...member("editor"), user_id: TARGET, role: "editor", is_active: 1 };
      }
      if (/FROM profiles/.test(sql)) return { id: TARGET, username: "target", display_name: "Target", kuro_id: "KURO-ABC123" };
      return null;
    }
  });
  const result = await handleKuroD1StoreStudioAction("studio_set_member", {
    kuroId: "KURO-ABC123", role: "editor", isActive: true
  }, db, { id: OWNER });
  assert.equal(result.member.user_id, TARGET);
  assert.equal(db.calls.some(call => /FROM account_suspensions/.test(call.sql)), false);
  assert.equal(db.calls.some(call => /INSERT INTO kuro_store_studio_members/.test(call.sql)), true);
  // Supabase's shared account gate denies the suspended account when it attempts to use the service.
});

test("Shop Studio item updates retain D1 metadata and the existing item key", async () => {
  const writes = [];
  const db = mockDb({
    first: async (sql, values) => {
      if (/kuro_store_studio_members/.test(sql)) return member();
      if (/SELECT id,item_key,metadata,frame_layer_mode/.test(sql)) return {
        id: ITEM, item_key: "existing-key", metadata: "{\"legacy\":true}", frame_layer_mode: "under",
        created_at: "before", created_by: OWNER
      };
      if (/SELECT id FROM kuro_store_items WHERE item_key/.test(sql)) return null;
      if (/SELECT id,item_key,name,description,category/.test(sql)) return {
        id: ITEM, item_key: "existing-key", name: "Updated", category: "frame", is_active: 1,
        is_free: 0, frame_layer_mode: "under"
      };
      return null;
    },
    run: async (sql, values) => { writes.push({ sql, values }); return { meta: { changes: 1 } }; }
  });
  const result = await handleKuroD1StoreStudioAction("studio_save_item", {
    itemId: ITEM, name: "Updated", description: "", category: "frame", rarity: "rare",
    icon: "✦", priceKC: 500, sortOrder: 20, imageUrl: null
  }, db, { id: OWNER });
  assert.equal(result.item.item_key, "existing-key");
  assert.equal(result.item.is_active, true);
  const update = writes.find(row => /UPDATE kuro_store_items/.test(row.sql));
  assert.ok(update);
  assert.doesNotMatch(update.sql, /metadata\s*=/i);
});

test("Shop Studio delete uses soft delete and preserves owned inventory history", async () => {
  const writes = [];
  const db = mockDb({
    first: async sql => {
      if (/kuro_store_studio_members/.test(sql)) return member();
      if (/SELECT id,name,deleted_at,is_active FROM kuro_store_items/.test(sql)) return { id: ITEM, name: "Owned cosmetic", deleted_at: "now", is_active: 0 };
      return null;
    },
    run: async (sql, values) => { writes.push({ sql, values }); return { meta: { changes: 1 } }; }
  });
  const result = await handleKuroD1StoreStudioAction("studio_delete_item", { itemId: ITEM }, db, { id: OWNER });
  assert.equal(result.item.is_active, false);
  assert.ok(writes.some(row => /UPDATE kuro_store_items SET is_active=0,deleted_at=\?/.test(row.sql)));
  assert.ok(writes.every(row => !/DELETE FROM kuro_store_user_inventory|DELETE FROM kuro_store_transactions/.test(row.sql)));
});

const PACK = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const STICKER = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const STICKER_URL = "https://cprvpphlfpmiegjiutjn.supabase.co/storage/v1/object/public/kuro-store-assets/stickers/" + PACK + "/sample.webp";

test("LINE Studio is owner-only even when a user is a Shop Studio editor", async () => {
  const db = mockDb({
    first: async sql => /kuro_store_studio_members/.test(sql) ? member("editor") : null
  });
  await assert.rejects(
    handleKuroD1StoreStudioAction("line_sticker_list", {}, db, { id: OWNER }),
    error => error.status === 403 && /ownerのみ/.test(error.message)
  );
});

test("LINE Studio saves pack metadata and image URLs only from its dedicated storage folder", async () => {
  const writes = [];
  const row = {
    id: PACK, name: "KURO Friends", description: "テスト用",
    stickers_json: JSON.stringify([{ id: STICKER, name: "やった", imageUrl: STICKER_URL }]),
    is_published: 1, sort_order: 10, created_at: "a", updated_at: "b", published_at: "b"
  };
  const db = mockDb({
    first: async sql => {
      if (/kuro_store_studio_members/.test(sql)) return member("owner");
      if (/SELECT id FROM kuro_sns_sticker_packs/.test(sql)) return { id: PACK };
      if (/SELECT id,name,description,stickers_json/.test(sql)) return row;
      return null;
    },
    run: async (sql, values) => { writes.push({ sql, values }); return { meta: { changes: 1 } }; }
  });
  const result = await handleKuroD1StoreStudioAction("line_sticker_save", {
    packId: PACK, name: row.name, description: row.description, sortOrder: 10,
    isPublished: true,
    stickers: [{ id: STICKER, name: "やった", imageUrl: STICKER_URL }]
  }, db, { id: OWNER });
  assert.equal(result.pack.id, PACK);
  assert.equal(result.pack.isPublished, true);
  assert.deepEqual(result.pack.stickers, [{ id: STICKER, name: "やった", imageUrl: STICKER_URL }]);
  assert.ok(writes.some(call => /UPDATE kuro_sns_sticker_packs/.test(call.sql)));
});

test("LINE Studio rejects sticker images outside the dedicated asset bucket", async () => {
  const writes = [];
  const db = mockDb({
    first: async sql => /kuro_store_studio_members/.test(sql) ? member("owner") : null,
    run: async (sql, values) => { writes.push({ sql, values }); return { meta: { changes: 1 } }; }
  });
  await assert.rejects(
    handleKuroD1StoreStudioAction("line_sticker_save", {
      packId: PACK, name: "Fake", sortOrder: 0, isPublished: true,
      stickers: [{ id: STICKER, name: "outside", imageUrl: "https://attacker.example/image.png" }]
    }, db, { id: OWNER }),
    error => error.status === 400 && /専用の保存先/.test(error.message)
  );
  assert.equal(writes.length, 0);
});

test("LINE Studio pack deletion is restricted to owners", async () => {
  const db = mockDb({
    first: async sql => /kuro_store_studio_members/.test(sql) ? member("editor") : null
  });
  await assert.rejects(
    handleKuroD1StoreStudioAction("line_sticker_delete", { packId: PACK }, db, { id: OWNER }),
    error => error.status === 403
  );
});

test("LINE Studio creates a new pack when the editor supplies a pre-generated pack ID", async () => {
  const writes = [];
  let insertedId = "";
  const row = {
    id: PACK, name: "New pack", description: "", stickers_json: JSON.stringify([{ id: STICKER, name: "Hello", imageUrl: STICKER_URL }]),
    is_published: 0, sort_order: 100, created_at: "a", updated_at: "b", published_at: null
  };
  const db = mockDb({
    first: async sql => {
      if (/kuro_store_studio_members/.test(sql)) return member("owner");
      if (/SELECT id FROM kuro_sns_sticker_packs/.test(sql)) return null;
      if (/SELECT id,name,description,stickers_json/.test(sql)) return { ...row, id: insertedId };
      return null;
    },
    run: async (sql, values) => {
      writes.push({ sql, values });
      if (/INSERT INTO kuro_sns_sticker_packs/.test(sql)) insertedId = values[0];
      return { meta: { changes: 1 } };
    }
  });
  const result = await handleKuroD1StoreStudioAction("line_sticker_save", {
    packId: PACK, name: row.name, description: "", sortOrder: 100, isPublished: false,
    stickers: [{ id: STICKER, name: "Hello", imageUrl: STICKER_URL }]
  }, db, { id: OWNER });
  assert.equal(result.pack.id, PACK);
  assert.ok(writes.some(call => /INSERT INTO kuro_sns_sticker_packs/.test(call.sql)));
  assert.equal(writes.some(call => /UPDATE kuro_sns_sticker_packs/.test(call.sql)), false);
});
