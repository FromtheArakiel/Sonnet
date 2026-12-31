import test from "node:test";
import assert from "node:assert/strict";
import { resolveSidebarDrag } from "../src/frontend/workbench-layout.js";

test("a visible sidebar snaps closed below half of its minimum width", () => {
  const start = {
    visible: true,
    width: 300,
    savedWidth: 300,
  };
  assert.deepEqual(resolveSidebarDrag(start, -216), {
    visible: false,
    width: 300,
  });
  assert.deepEqual(resolveSidebarDrag(start, -215), {
    visible: true,
    width: 170,
  });
});

test("a hidden sidebar remains closed until dragged past the snap threshold", () => {
  const start = {
    visible: false,
    width: 0,
    savedWidth: 300,
  };
  assert.deepEqual(resolveSidebarDrag(start, 84), {
    visible: false,
    width: 300,
  });
  assert.deepEqual(resolveSidebarDrag(start, 85), {
    visible: true,
    width: 170,
  });
  assert.deepEqual(resolveSidebarDrag(start, 220), {
    visible: true,
    width: 220,
  });
});

test("visible sidebar widths are clamped to the supported range", () => {
  assert.deepEqual(
    resolveSidebarDrag(
      { visible: true, width: 300, savedWidth: 300 },
      -150,
    ),
    { visible: true, width: 170 },
  );
  assert.deepEqual(
    resolveSidebarDrag(
      { visible: true, width: 790, savedWidth: 790 },
      100,
    ),
    { visible: true, width: 800 },
  );
});
