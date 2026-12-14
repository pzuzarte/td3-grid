"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const SoundFolder = require("../folder.js");

// A folder in memory that behaves like the one Chrome hands over.
function fakeFolder() {
  const entries = new Map();
  const fileHandle = (name) => ({
    kind: "file",
    getFile: async () => {
      const bytes = entries.get(name);
      return { lastModified: 0, arrayBuffer: async () => bytes.buffer.slice(0), text: async () => new TextDecoder().decode(bytes) };
    },
    createWritable: async () => {
      let written = new Uint8Array();
      return { write: async (bytes) => { written = new Uint8Array(bytes); }, close: async () => { entries.set(name, written); } };
    },
  });
  const folder = {
    getFileHandle: async (name, { create } = {}) => {
      if (!entries.has(name)) {
        if (!create) throw Object.assign(new Error("missing"), { name: "NotFoundError" });
        entries.set(name, new Uint8Array());
      }
      return entries.get(name) instanceof Uint8Array ? fileHandle(name) : entries.get(name);
    },
    getDirectoryHandle: async (name, { create } = {}) => {
      if (!entries.has(name)) {
        if (!create) throw new Error("missing");
        entries.set(name, fakeFolder());
      }
      return entries.get(name);
    },
    removeEntry: async (name) => {
      if (!entries.delete(name)) throw new Error("missing");
    },
  };
  folder.entries = async function* list() {
    for (const [name, value] of entries) yield [name, value instanceof Uint8Array ? fileHandle(name) : { ...value, kind: "directory" }];
  };
  folder.files = entries;
  return folder;
}


const pattern = (fill) => new Uint8Array([0xF0, fill, 0xF7]);
const check = (bytes) => {
  if (bytes[0] !== 0xF0) throw new Error("no");
};

async function library(deep = true) {
  const root = fakeFolder();
  const made = SoundFolder.create({ db: "test", check, deep });
  made.folder = root;
  return { made, root };
}

test("a deep library reads folders inside it, naming files by their path", async () => {
  const { made, root } = await library();
  root.files.set("Top.syx", pattern(1));
  const acid = await root.getDirectoryHandle("Acid", { create: true });
  acid.files.set("Squelch.syx", pattern(2));
  const deeper = await acid.getDirectoryHandle("Old", { create: true });
  deeper.files.set("Rubber.syx", pattern(3));
  await root.getDirectoryHandle("Empty", { create: true });
  await made.refresh();
  assert.deepEqual(made.items.map((item) => item.name), ["Acid/Old/Rubber", "Acid/Squelch", "Top"]);
  assert.deepEqual(made.folders, ["Acid", "Acid/Old", "Empty"]);

  const shallow = SoundFolder.create({ db: "test", check });
  shallow.folder = root;
  await shallow.refresh();
  assert.deepEqual(shallow.items.map((item) => item.name), ["Top"], "without deep, only the top");
});

test("adding, renaming, moving and deleting keep each file in its folder", async () => {
  const { made, root } = await library();
  await made.refresh();
  const first = await made.add("Squelch", pattern(1), { id: "a" }, "Acid");
  assert.equal(first, "Acid/Squelch");
  assert.ok((await root.getDirectoryHandle("Acid")).files.has("Squelch.syx"));
  assert.equal(await made.add("Squelch", pattern(2), {}, "Acid"), "Acid/Squelch 2");
  assert.equal(await made.add("Squelch", pattern(3)), "Squelch", "the same name is free at the top");

  const item = made.items.find((entry) => entry.name === "Acid/Squelch");
  assert.equal(await made.rename(item, "Gloop"), "Acid/Gloop");
  assert.deepEqual(made.info["Acid/Gloop"], { id: "a" });
  assert.ok(!(await root.getDirectoryHandle("Acid")).files.has("Squelch.syx"));

  assert.equal(await made.move(item, ""), "Gloop");
  assert.ok(root.files.has("Gloop.syx"));
  assert.ok(!(await root.getDirectoryHandle("Acid")).files.has("Gloop.syx"));
  assert.deepEqual(made.info.Gloop, { id: "a" });
  const moved = made.items.find((entry) => entry.name === "Squelch");
  assert.equal(await made.move(moved, "Acid"), "Acid/Squelch", "a free name in the new folder");

  assert.equal(await made.makeFolder("Intros", "Acid"), "Acid/Intros");
  assert.ok(made.folders.includes("Acid/Intros"));
  await made.remove(item);
  assert.ok(!root.files.has("Gloop.syx"));
  assert.equal(SoundFolder.baseOf("Acid/Old/Rubber"), "Rubber");
  assert.equal(SoundFolder.dirOf("Acid/Old/Rubber"), "Acid/Old");
});
