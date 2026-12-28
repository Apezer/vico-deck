import assert from "node:assert/strict";
import { activeStep, navigationFor, steps, placeCard } from "../src/onboarding/steps.js";

// 老配置没有引导字段；跳过、完成和未知格式都不应强制弹出。
assert.equal(activeStep(undefined), null);
for (const state of ["completed", "skipped", "invalid"]) {
  assert.equal(activeStep({ version:1, state, step:"keys" }), null);
}
assert.equal(new Set(steps.map(step => step.id)).size, steps.length);
for (const step of steps) {
  assert.equal(activeStep({ version:1, state:"active", step:step.id }), step);
}
assert.equal(activeStep({ version:1, state:"active", step:"removed" }).id, "welcome");

// 跨页时只提示真实的菜单入口，抵达后才高亮页面内容。欢迎页和结束页保持原页面。
for (const step of steps) {
  assert.equal(navigationFor(step, step.page), null);
  if (step.page) {
    assert.ok(navigationFor(step, "other")?.label);
  } else {
    assert.equal(navigationFor(step, "settings"), null);
  }
}
assert.deepEqual(steps.filter(s => s.page === "settings").map(s => s.id), ["startup","auto-connect","updates"]);
const restored = activeStep({ version:1, state:"active", step:"updates" });
assert.equal(navigationFor(restored, "keys").label, "设置");
assert.equal(navigationFor(restored, "settings"), null);

// 顶栏、按键、下拉框、侧边栏和最小窗口下的启动设置组。
for (const [width, height, x, y, w, h, cardHeight] of [
  [1060, 680, 626, 11, 185, 40, 400],
  [1060, 680, 266, 464, 170, 150, 324],
  [1060, 680, 272, 618, 705, 39, 298],
  [1280, 820, 826, 330, 377, 39, 298],
  [1060, 680, 14, 484, 176, 41, 194],
  [1060, 680, 270, 76, 710, 260, 298],
  [1060, 680, 270, 86, 710, 260, 298]
]) {
  const rect = { left:x, right:x+w, top:y, bottom:y+h };
  const card = { width:350, height:cardHeight };
  const { left, top } = placeCard(rect, card, width, height);
  assert.ok(left >= 0 && left + card.width <= width);
  assert.ok(top >= 0 && top + card.height <= height);
  assert.ok(left >= rect.right || left + card.width <= rect.left ||
    top >= rect.bottom || top + card.height <= rect.top);
}
console.log("引导进度恢复、跨页导航、设置讲解和控件避让测试通过");
