import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { activeStep, navigationFor, steps } from "./steps";

export function useOnboarding(config, setConfig, page) {
  const [foreground, setForeground] = useState(false);
  const [example, setExample] = useState({ key:1, pressed:false });
  const [editing, setEditing] = useState(false);
  const [origin, setOrigin] = useState(null);
  const step = foreground ? activeStep(config?.onboarding) : null;
  const navigation = navigationFor(step, page);
  const showPressedKey = useCallback(key => {
    // 长按心跳不要反复移动引导卡片。
    setExample(prev => prev.key === key && prev.pressed ? prev : { key, pressed:true });
  }, []);

  // 托盘启动时 Electron 可能仍在渲染页面；只在主窗口首次获得焦点后展示。
  useEffect(() => {
    const activate = () => setForeground(true);
    if (document.hasFocus()) activate();
    else window.addEventListener("focus", activate, { once:true });
    return () => window.removeEventListener("focus", activate);
  }, []);

  useLayoutEffect(() => {
    setExample({ key:1, pressed:false });
    setEditing(false);
  }, [step, page]);

  function navigate(target, state = "active") {
    setOrigin(step);
    setConfig(current => ({
      ...current, onboarding:{ version:1, state, step:target.id }
    }));
  }

  const index = steps.indexOf(step);
  return {
    step:editing ? null : step,
    index, example, setEditing, navigation,
    canReturn:!navigation || Boolean(origin),
    switchExample:() => setExample({ key:example.key === 9 ? 1 : 9, pressed:false }),
    onPress:step?.id === "keys" && !editing ? showPressedKey : null,
    replay:() => navigate(steps[0]),
    skip:() => navigate(step, "skipped"),
    previous:() => navigate(navigation && origin ? origin : steps[index - 1]),
    next:() => index === steps.length - 1 ? navigate(step, "completed") : navigate(steps[index + 1])
  };
}
