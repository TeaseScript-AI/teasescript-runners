import assert from "node:assert/strict";
import test from "node:test";
import { removeEarlierStores } from "../../player/persistence/earlier-stores.js";

test("the page's opening removes the earlier build's photos and values, not the scripts' names or another setting", (context) => {
  const removed: string[] = [];
  Object.assign(globalThis, {
    indexedDB: { deleteDatabase: (name: string) => void removed.push(name) },
  });
  context.after(() => Reflect.deleteProperty(globalThis, "indexedDB"));
  const items = [
    'player-storage:["tease","k"]',
    'player-storage-head:"tease"',
    'player-storage-generation:["tease","0a","k"]',
    'player-storage-import:["tease","0a"]',
    'player-storage-name:"tease"',
    "player-theme",
  ];
  // Item names are a storage's own keys, as here.
  class Items {
    removeItem(name: string) {
      Reflect.deleteProperty(this, name);
    }
  }
  const storage = Object.assign(new Items(), Object.fromEntries(items.map((name) => [name, "1"])));
  removeEarlierStores(storage);
  assert.deepEqual(removed, ["teasescript-captured-media"]);
  assert.deepEqual(Object.keys(storage), items.slice(4));
});
