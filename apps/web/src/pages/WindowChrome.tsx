import { useLingui } from "@lingui/react/macro";
import { desktopBridge, windowChromeKind } from "../lib/desktop";

export function WindowChrome({ compact = false }: { compact?: boolean } = {}) {
  const { t } = useLingui();
  const desktop = desktopBridge();
  const kind = windowChromeKind(desktop);
  if (kind === "spacer") {
    return (
      <div
        className={compact ? "h-3 w-full shrink-0" : "h-3 w-[72px] shrink-0"}
        aria-hidden="true"
      />
    );
  }
  if (kind === "darwin") {
    return (
      <div
        className={compact ? "app-drag h-3 w-full shrink-0" : "app-drag h-3 w-[72px] shrink-0"}
        aria-hidden="true"
      />
    );
  }
  return (
    <div className={`app-drag flex shrink-0 gap-[7px] ${compact ? "justify-center" : ""}`}>
      <button
        type="button"
        className="app-no-drag h-3 w-3 rounded-full bg-[#FF5F57]"
        aria-label={t`Close`}
        onClick={() => void desktop?.window.close()}
      />
      <button
        type="button"
        className="app-no-drag h-3 w-3 rounded-full bg-[#FEBC2E]"
        aria-label={t`Minimize`}
        onClick={() => void desktop?.window.minimize()}
      />
      <button
        type="button"
        className="app-no-drag h-3 w-3 rounded-full bg-[#28C840]"
        aria-label={t`Fullscreen`}
        onClick={() => void desktop?.window.toggleMaximize()}
      />
    </div>
  );
}
