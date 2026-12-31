import test from "node:test";
import assert from "node:assert/strict";
import {
  EditorGroups,
  WELCOME_INPUT,
  normalizeEditorGroups,
} from "../src/frontend/editor-groups.js";

test("each group keeps its own tabs, active input and MRU", () => {
  const groups = new EditorGroups(
    [
      { id: "group-1", tabs: ["README.md"], active: "README.md" },
    ],
    "group-1",
  );

  const split = groups.split("group-1");
  assert.equal(split.id, "group-2");
  assert.deepEqual(split.tabs, ["README.md"]);
  assert.equal(groups.activeGroupId, "group-2");

  groups.open("group-2", "go.sum");
  groups.open("group-2", "go.mod");
  groups.open("group-1", "notes.md");
  groups.activate("group-1", "README.md");

  assert.equal(groups.activeGroupId, "group-1");
  assert.deepEqual(groups.getGroup("group-1").tabs, [
    "README.md",
    "notes.md",
  ]);
  assert.deepEqual(groups.getGroup("group-2").tabs, [
    "README.md",
    "go.sum",
    "go.mod",
  ]);
  assert.equal(groups.getGroup("group-2").active, "go.mod");
});

test("closing activates the most recent tab in the same group", () => {
  const groups = new EditorGroups(
    [
      {
        id: "group-1",
        tabs: ["a.txt", "b.txt", "c.txt"],
        active: "c.txt",
        mru: ["c.txt", "a.txt", "b.txt"],
      },
      { id: "group-2", tabs: ["d.txt"], active: "d.txt" },
    ],
    "group-1",
  );

  const result = groups.close("group-1", "c.txt");
  assert.equal(result.nextActive, "a.txt");
  assert.equal(groups.getGroup("group-1").active, "a.txt");
  assert.equal(groups.groups.length, 2);
});

test("closing the last tab removes an empty secondary group only", () => {
  const groups = new EditorGroups(
    [
      { id: "group-1", tabs: ["README.md"], active: "README.md" },
      { id: "group-2", tabs: ["go.mod"], active: "go.mod" },
    ],
    "group-2",
  );

  const result = groups.close("group-2", "go.mod");
  assert.equal(result.removedGroupId, "group-2");
  assert.equal(groups.groups.length, 1);
  assert.equal(groups.activeGroupId, "group-1");

  groups.close("group-1", "README.md");
  assert.equal(groups.groups.length, 1);
  assert.equal(groups.activeGroup.tabs.length, 0);
});

test("join transfers all source tabs without duplicating target tabs", () => {
  const groups = new EditorGroups(
    [
      { id: "group-1", tabs: ["README.md", "go.mod"], active: "go.mod" },
      { id: "group-2", tabs: ["go.mod", "go.sum"], active: "go.sum" },
    ],
    "group-2",
  );

  groups.join("group-2", "group-1");
  assert.equal(groups.groups.length, 1);
  assert.deepEqual(groups.activeGroup.tabs, [
    "README.md",
    "go.mod",
    "go.sum",
  ]);
  assert.equal(groups.activeGroup.active, "go.sum");
});

test("legacy sessions migrate to one group and welcome remains an editor input", () => {
  const normalized = normalizeEditorGroups(
    [
      {
        id: "group-1",
        tabs: [WELCOME_INPUT, "README.md"],
        active: WELCOME_INPUT,
      },
    ],
    "missing",
  );
  assert.equal(normalized.activeGroup, "group-1");
  assert.deepEqual(normalized.groups[0].tabs, [
    WELCOME_INPUT,
    "README.md",
  ]);
  assert.equal(normalized.groups[0].active, WELCOME_INPUT);
});

test("an intentionally empty editor group stays empty", () => {
  const groups = new EditorGroups([], "group-1");
  assert.equal(groups.groups.length, 1);
  assert.deepEqual(groups.activeGroup.tabs, []);
  assert.equal(groups.activeGroup.active, "");
});

test("splitting a singleton welcome input creates an empty destination group", () => {
  const groups = new EditorGroups(
    [
      {
        id: "group-1",
        tabs: [WELCOME_INPUT],
        active: WELCOME_INPUT,
      },
    ],
    "group-1",
  );
  const right = groups.split("group-1", "");
  assert.deepEqual(right.tabs, []);
  assert.equal(right.active, "");
  assert.equal(groups.activeGroupId, right.id);
  assert.deepEqual(groups.getGroup("group-1").tabs, [WELCOME_INPUT]);
});
