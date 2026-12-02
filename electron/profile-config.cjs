/**
 * 为旧版桌面配置补充旋钮按压绑定，默认使用当前版本的按住说话动作。
 *
 * 这里只迁移 settings.json；固件 NVS 使用自己的存储版本，格式不匹配时直接
 * 恢复出厂预设。传入值会被完整克隆，避免读取配置时修改默认对象。
 */
function normalizeProfileInputs(profiles, defaultProfiles, options = {}) {
  return structuredClone(profiles).map((profile, index) => {
    const mappings = Array.isArray(profile?.mappings) ? structuredClone(profile.mappings) : [];
    const knobIndex = mappings.findIndex((mapping) => mapping.key === 9);
    const defaultKnob = defaultProfiles[index]?.mappings?.find((mapping) => mapping.key === 9);
    if (knobIndex < 0 && defaultKnob) {
      mappings.push(structuredClone(defaultKnob));
    } else if (options.replaceTemporaryPlayPause && defaultKnob &&
        mappings[knobIndex]?.type === "media" && mappings[knobIndex]?.value === "PLAY_PAUSE") {
      // schema 4 只存在于本次尚未发布的开发版本，安全撤销它的临时默认值。
      mappings[knobIndex] = structuredClone(defaultKnob);
    }
    mappings.sort((left, right) => left.key - right.key);
    return { ...profile, mappings };
  });
}

module.exports = { normalizeProfileInputs };
