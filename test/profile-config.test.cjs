const assert = require("node:assert/strict");
const defaultProfiles = require("../shared/default-profiles.json");
const { normalizeProfileInputs } = require("../electron/profile-config.cjs");

const oldProfiles = structuredClone(defaultProfiles).map((profile) => ({
  ...profile,
  mappings:profile.mappings.filter((mapping) => mapping.key !== 9)
}));
oldProfiles[0].mappings.reverse();

const migrated = normalizeProfileInputs(oldProfiles, defaultProfiles);
assert.equal(migrated.length, 5);
for (const profile of migrated) {
  assert.deepEqual(profile.mappings.map((mapping) => mapping.key), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(profile.mappings[8].value, "PUSH_TO_TALK");
}
assert.equal(oldProfiles[0].mappings.length, 8, "迁移不得修改调用方的原始配置");

const temporaryProfiles = structuredClone(defaultProfiles).map((profile) => ({
  ...profile,
  mappings:profile.mappings.map((mapping) => mapping.key === 9
    ? { key:9, type:"media", value:"PLAY_PAUSE", label:"播放 / 暂停" }
    : mapping)
}));
const reverted = normalizeProfileInputs(temporaryProfiles, defaultProfiles, {
  replaceTemporaryPlayPause:true
});
assert.ok(reverted.every((profile) => profile.mappings[8].value === "PUSH_TO_TALK"));

console.log("Profile config migration passed: legacy profiles gain encoder press binding");
