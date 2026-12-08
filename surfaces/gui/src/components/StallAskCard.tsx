/** In-transcript ask before the stall watchdog auto-stops a quiet turn. */

import { useTranslation } from "react-i18next";

export function StallAskCard({
  quietSec,
  autoStopEnabled,
  autoStopSec,
  onContinue,
  onStop,
  onOpenSettings,
}: {
  quietSec: number;
  autoStopEnabled: boolean;
  autoStopSec: number;
  onContinue: () => void;
  onStop: () => void;
  onOpenSettings?: () => void;
}) {
  const { t } = useTranslation();
  const mins = Math.max(1, Math.round(quietSec / 60));
  return (
    <div className="stall-ask-card" data-testid="stall-ask-card" role="alertdialog" aria-labelledby="stall-ask-title">
      <div className="stall-ask-title" id="stall-ask-title">
        {t("app.stall_ask.title")}
      </div>
      <p className="stall-ask-body">
        {t("app.stall_ask.body", { minutes: mins, seconds: quietSec })}
      </p>
      {autoStopEnabled && (
        <p className="stall-ask-hint">
          {t("app.stall_ask.auto_stop_hint", { seconds: autoStopSec })}
        </p>
      )}
      <div className="stall-ask-actions">
        <button type="button" className="btn primary" data-testid="stall-ask-continue" onClick={onContinue}>
          {t("app.stall_ask.continue")}
        </button>
        <button type="button" className="btn" data-testid="stall-ask-stop" onClick={onStop}>
          {t("app.stall_ask.stop")}
        </button>
        {onOpenSettings && (
          <button type="button" className="btn linkish" data-testid="stall-ask-settings" onClick={onOpenSettings}>
            {t("app.stall_ask.settings")}
          </button>
        )}
      </div>
    </div>
  );
}
